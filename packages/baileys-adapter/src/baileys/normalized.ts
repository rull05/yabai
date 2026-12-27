import { Readable } from 'node:stream'
import makeWASocket, { DisconnectReason, downloadMediaMessage, getContentType, proto, type AnyMessageContent, jidNormalizedUser, normalizeMessageContent, type WAMessage, type WAMessageKey, type WASocket } from 'baileys'
import pino from 'pino'
import { createIdentityResolver } from './identity-resolution.js'
import { mediaContent, nativeMedia } from './normalized-media.js'
import { buildSocketConnection, type NativeAuthState, type NativePairingOptions } from './socket.js'
import { TransportError, TransportUnsupportedError } from 'yabai/transport'
import type { TransportDelivery, TransportMessageTarget, TransportAdapter, TransportIdentity, TransportIngress, TransportMessage, TransportMessageSnapshot, TransportParticipant } from 'yabai/transport'

export interface TransportOptions {
    readonly auth: NativeAuthState | Promise<NativeAuthState>
    /** Native Baileys logger. Silent unless explicitly supplied. */
    readonly logger?: NonNullable<Parameters<typeof makeWASocket>[0]['logger']>
    readonly startupTimeout?: number
    readonly pairing?: NativePairingOptions
    /** Explicit QR callback; pairing-code mode does not emit QR. */
    readonly onQr?: (qr: string) => void
}

const user = /^\d+@(lid|s\.whatsapp\.net)$/
const deviceUser = /^\d+(?:_\d+)?(?::\d+)?@(lid|s\.whatsapp\.net|c\.us)$/
const group = /^\d+(?:-\d+)?@g\.us$/

const validMessageId = (id: unknown): id is string => typeof id === 'string' && id.length > 0 && id.length <= 256 && !/[\x00-\x1f\x7f]/.test(id)

function canonical(value?: string | null): string | undefined {
    if (typeof value !== 'string' || !deviceUser.test(value)) return
    const normalized = jidNormalizedUser(value)
    return user.test(normalized) ? normalized : undefined
}

function normalizeIdentity(id?: string | null, alt?: string | null): TransportIdentity | undefined {
    const primary = canonical(id)
    const alternate = canonical(alt)
    if (!primary || (alt && !alternate)) return
    if (!alternate || alternate === primary) return { id: primary }
    if (primary.endsWith('@lid') && alternate.endsWith('@s.whatsapp.net')) return { id: primary, phone: alternate }
    if (alternate.endsWith('@lid') && primary.endsWith('@s.whatsapp.net')) return { id: alternate, phone: primary }
}

function sender(key: WAMessageKey, bot: TransportIdentity): Pick<TransportMessage, 'id' | 'chatId' | 'sender' | 'fromMe'> | undefined {
    const jid = key.remoteJid
    if (!jid || !validMessageId(key.id)) return
    const chatId = group.test(jid) ? jid : canonical(jid)
    if (!chatId) return
    const identity = key.fromMe ? bot : group.test(jid)
        ? normalizeIdentity(key.participant, key.participantAlt)
        : normalizeIdentity(jid, key.remoteJidAlt)
    if (identity) return { id: key.id, chatId, sender: identity, fromMe: key.fromMe === true }
}

function normalizeText(raw: WAMessage, bot: TransportIdentity): TransportMessage | undefined {
    const source = sender(raw.key, bot)
    if (!source || raw.message?.protocolMessage) return
    const content = normalizeMessageContent(raw.message)
    switch (getContentType(content)) {
        case 'conversation': return typeof content?.conversation === 'string' ? { ...source, text: content.conversation } : undefined
        case 'extendedTextMessage': {
            const message = content?.extendedTextMessage
            if (typeof message?.text !== 'string') return
            const mentions = message.contextInfo?.mentionedJid?.map(canonical).filter((id): id is string => id !== undefined)
            return { ...source, text: message.text, ...(mentions?.length ? { mentions } : {}) }
        }
        case 'buttonsResponseMessage': {
            const id = content?.buttonsResponseMessage?.selectedButtonId
            if (id) return { ...source, text: id, selection: { kind: 'button', id } }
            return
        }
        case 'listResponseMessage': {
            const id = content?.listResponseMessage?.singleSelectReply?.selectedRowId
            if (id) return { ...source, text: id, selection: { kind: 'list', id } }
            return
        }
    }
}

/** Context is used only for supported messages. Embedded quotes are sender-supplied snapshots. */
function messageContext(raw: WAMessage) {
    const body = raw.message
    switch (getContentType(body ?? undefined)) {
        case 'extendedTextMessage': return body?.extendedTextMessage?.contextInfo
        case 'imageMessage': return body?.imageMessage?.contextInfo
        case 'videoMessage': return body?.videoMessage?.contextInfo
        case 'audioMessage': return body?.audioMessage?.contextInfo
        case 'stickerMessage': return body?.stickerMessage?.contextInfo
        case 'documentMessage': return body?.documentMessage?.contextInfo
        case 'documentWithCaptionMessage': return body?.documentWithCaptionMessage?.message?.documentMessage?.contextInfo
    }
}

function sameIdentity(a: TransportIdentity, b: TransportIdentity): boolean {
    return a.id === b.id || a.id === b.phone || a.phone === b.id || (a.phone !== undefined && a.phone === b.phone)
}

/** Embedded media must use ordinary WhatsApp download locations. Never request a
 * native reupload using a synthetic key. */
function safeEmbeddedMedia(raw: WAMessage): boolean {
    const body = raw.message
    const type = getContentType(body ?? undefined)
    const part = type === 'imageMessage' ? body?.imageMessage
        : type === 'videoMessage' ? body?.videoMessage
        : type === 'audioMessage' ? body?.audioMessage
        : type === 'stickerMessage' ? body?.stickerMessage
        : type === 'documentMessage' ? body?.documentMessage
        : type === 'documentWithCaptionMessage' ? body?.documentWithCaptionMessage?.message?.documentMessage
        : undefined
    if (!part) return false
    const { url, directPath } = part
    if (directPath != null && (typeof directPath !== 'string' || !/^\/(?!\/)[^\s\\\x00-\x1f\x7f]+$/.test(directPath))) return false
    if (url != null) {
        try {
            const parsed = new URL(url)
            if (parsed.protocol !== 'https:' || !parsed.hostname.endsWith('.whatsapp.net') || parsed.username || parsed.password || parsed.port) return false
        } catch { return false }
    }
    return !!(url || directPath)
}

/** Opt-in Baileys transport using the same contract as external adapters. */
export function createTransport(options: TransportOptions, createSocket: typeof makeWASocket = makeWASocket,
    download: typeof downloadMediaMessage = downloadMediaMessage): TransportAdapter {
    let bot: TransportIdentity | undefined
    function account(): TransportIdentity {
        if (!bot) throw new Error('Baileys transport identity is not available before startup')
        return bot
    }
    const timeout = options.startupTimeout ?? 120_000
    if (!Number.isInteger(timeout) || timeout < 1 || timeout > 300_000) throw new RangeError('Invalid Baileys startup timeout')
    const logger = options.logger ?? pino({ level: 'silent' })
    let ingress: TransportIngress | undefined
    let latest: WASocket | undefined
    let ready: WASocket | undefined
    let resolveReadyIdentity: ReturnType<typeof createIdentityResolver> | undefined
    let rejectStartup: ((error: Error) => void) | undefined
    const messages = new Map<string, { raw: WAMessage; mediaId?: string; sender?: TransportIdentity; snapshot?: TransportMessageSnapshot }>()
    // Unverified embedded quotes never become observed messages or mutation targets.
    const embeddedMedia = new Map<string, { chatId: string; messageId: string; raw: WAMessage }>()
    const unsupportedOriginals = new Set<string>()
    function clearMessages() { messages.clear(); embeddedMedia.clear(); unsupportedOriginals.clear() }
    let mediaSequence = 0
    const messageKey = (chatId: string, id: string) => JSON.stringify([chatId, id])
    function remember(chatId: string, id: string, raw: WAMessage, hasMedia = false, sender?: TransportIdentity): string | undefined {
        const key = messageKey(chatId, id)
        // Repeated upserts for the same message keep a valid reference. Eviction or
        // reconnect invalidates it, even if the backend later reuses the message ID.
        const mediaId = hasMedia ? messages.get(key)?.mediaId ?? `media-${++mediaSequence}` : undefined
        unsupportedOriginals.delete(key)
        messages.set(key, { raw, mediaId, sender })
        if (messages.size > 1024) messages.delete(messages.keys().next().value!)
        return mediaId
    }

    async function quotedSnapshot(raw: WAMessage, source: TransportMessage,
        resolveIdentity: ReturnType<typeof createIdentityResolver>, active: () => boolean): Promise<TransportMessageSnapshot | undefined> {
        const context = messageContext(raw)
        if (!context || !validMessageId(context.stanzaId) || !context.quotedMessage || context.stanzaId === raw.key.id) return
        const chatId = source.chatId
        if (context.remoteJid && (group.test(chatId) ? context.remoteJid : canonical(context.remoteJid)) !== chatId) return
        const key = messageKey(chatId, context.stanzaId)
        const cached = messages.get(key)
        if (cached) {
            const snapshot = cached.snapshot
            if (!snapshot) return
            if (context.participant) {
                const participant = normalizeIdentity(context.participant)
                if (!participant || (!sameIdentity(participant, snapshot.sender) && !sameIdentity(await resolveIdentity(participant), snapshot.sender))) return
            }
            return active() ? snapshot : undefined
        }
        if (unsupportedOriginals.has(key)) return
        // A cache miss is not proof of authorship. Normalize the embedded body,
        // but never register it as an observed original or an operation target.
        const claimed = normalizeIdentity(context.participant)
        if (!claimed) return
        let identity = await resolveIdentity(claimed)
        if (!active()) return
        const fromMe = sameIdentity(identity, account())
        if (fromMe) identity = account()
        else if (!group.test(chatId)) {
            const peer = source.fromMe ? await resolveIdentity({ id: chatId }) : source.sender
            if (!sameIdentity(identity, peer)) return
            identity = peer
        }
        if (!active()) return
        // A concurrent upsert may have filled the cache while aliases resolved.
        if (messages.has(key)) return quotedSnapshot(raw, source, resolveIdentity, active)
        if (unsupportedOriginals.has(key)) return
        const body = context.quotedMessage
        // Never unwrap protected, ephemeral or protocol payloads for fallback.
        if (body.viewOnceMessage || body.viewOnceMessageV2 || body.viewOnceMessageV2Extension || body.ephemeralMessage || body.protocolMessage) return
        // Protobuf messages should contain one content variant, plus optional context metadata.
        if (Object.keys(body).filter(key => key !== 'messageContextInfo' && body[key as keyof typeof body] != null).length !== 1) return
        const nested = body.documentWithCaptionMessage?.message
        if (nested && (Object.keys(nested).filter(key => key !== 'messageContextInfo' && nested[key as keyof typeof nested] != null).length !== 1 || !nested.documentMessage)) return
        const quoted: WAMessage = {
            key: { id: context.stanzaId, remoteJid: chatId, fromMe,
                ...(group.test(chatId) ? { participant: identity.id, participantAlt: identity.phone } : {}) },
            message: body,
        }
        const base = { id: context.stanzaId, sender: identity, fromMe }
        const attachment = nativeMedia(quoted)
        if (attachment) {
            if (!safeEmbeddedMedia(quoted)) return { ...base, text: attachment.text }
            const mediaId = `media-${++mediaSequence}`
            embeddedMedia.set(mediaId, { chatId, messageId: base.id, raw: quoted })
            if (embeddedMedia.size > 1024) embeddedMedia.delete(embeddedMedia.keys().next().value!)
            return { ...base, text: attachment.text, media: { ...attachment.media, id: mediaId } }
        }
        switch (getContentType(body)) {
            case 'conversation': return typeof body.conversation === 'string' ? { ...base, text: body.conversation } : undefined
            case 'extendedTextMessage': return typeof body.extendedTextMessage?.text === 'string' ? { ...base, text: body.extendedTextMessage.text } : undefined
        }
    }

    function observeSocket(socket: WASocket, active: () => boolean): void {
        latest = socket
        const receiver = ingress
        const connected = () => active() && ready === socket ? ingress : undefined
        const resolveIdentity = createIdentityResolver(socket.signalRepository?.lidMapping, canonical)
        resolveReadyIdentity = resolveIdentity
        const enrich = async <T extends Pick<TransportMessage, 'sender' | 'fromMe'>>(message: T): Promise<T> =>
            message.fromMe ? message : { ...message, sender: await resolveIdentity(message.sender) }
        socket.ev.on('connection.update', update => {
            if (latest !== socket || ingress !== receiver || update.connection !== 'close') return
            if (ready === socket) {
                ready = undefined
                resolveReadyIdentity = undefined
                clearMessages()
                receiver?.connectionState?.({ state: 'reconnecting' })
            }
        })
        socket.ev.on('messages.upsert', async event => {
            const receiver = connected()
            if (!receiver || event.type !== 'notify') return
            try {
                const batch: TransportMessage[] = []
                for (const raw of event.messages) {
                    const attachment = nativeMedia(raw)
                    const address = attachment ? sender(raw.key, account()) : undefined
                    const original: TransportMessage | undefined = attachment ? (address && { ...address, text: attachment.text }) : normalizeText(raw, account())
                    if (!original) {
                        const address = sender(raw.key, account())
                        if (address) {
                            const key = messageKey(address.chatId, address.id)
                            if (!messages.has(key)) {
                                unsupportedOriginals.add(key)
                                if (unsupportedOriginals.size > 1024) unsupportedOriginals.delete(unsupportedOriginals.values().next().value!)
                            }
                        }
                        continue
                    }
                    const source = await enrich(original)
                    if (connected() !== receiver) return
                    const context = messageContext(raw)
                    const mentions = context?.mentionedJid?.map(canonical).filter((id): id is string => id !== undefined) ?? source.mentions
                    const quoted = await quotedSnapshot(raw, source, resolveIdentity, () => connected() === receiver)
                    if (connected() !== receiver) return
                    const mediaId = remember(source.chatId, source.id, raw, !!attachment, source.sender)
                    const snapshot: TransportMessageSnapshot = {
                        id: source.id, sender: source.sender, fromMe: source.fromMe,
                        text: source.text,
                        ...(typeof raw.pushName === 'string' ? { pushName: raw.pushName } : {}),
                        ...(attachment ? { media: { ...attachment.media, id: mediaId! } } : {}),
                        ...(source.selection ? { selection: source.selection } : {}),
                    }
                    messages.get(messageKey(source.chatId, source.id))!.snapshot = snapshot
                    batch.push({ ...snapshot, chatId: source.chatId, ...(mentions?.length ? { mentions } : {}), ...(quoted ? { quoted } : {}) })
                }
                if (batch.length && connected() === receiver) await receiver.receiveBatch(batch)
            } catch (err) { logger.error({ err }, 'Normalized Baileys message delivery failed') }
        })
        socket.ev.on('messages.reaction', async entries => {
            for (const { key, reaction } of entries) {
                if (!reaction.key || !key?.id || key.remoteJid !== reaction.key.remoteJid) continue
                const receiver = connected()
                if (!receiver) continue
                const source = sender(reaction.key, account())
                if (!source) continue
                try {
                    const event = await enrich(source)
                    if (connected() === receiver) receiver.reaction({ ...event, targetId: key.id, text: reaction.text ?? '' })
                }
                catch (err) { logger.error({ err }, 'Normalized Baileys reaction delivery failed') }
            }
        })
        socket.ev.on('groups.update', entries => {
            for (const { id } of entries) if (id && group.test(id)) connected()?.invalidateGroup(id)
        })
        socket.ev.on('group-participants.update', event => {
            const receiver = connected()
            if (!receiver || !group.test(event.id)) return
            if (event.action === 'add' || event.action === 'remove') {
                const participants = event.participants.map(p => canonical(p.id)).filter((id): id is string => id !== undefined)
                receiver.membership(event.id, event.action, participants)
            } else receiver.invalidateGroup(event.id)
        })
    }

    const connection = buildSocketConnection({
        auth: options.auth, pairing: options.pairing, onQr: options.onQr, config: { logger }, observeSocket,
        onTerminalClose(statusCode) {
            const reason = statusCode === DisconnectReason.loggedOut ? 'account logged out' : 'connection rejected'
            rejectStartup?.(new TransportError('AUTHENTICATION', `Baileys ${reason} during startup (status ${statusCode})`))
            ingress?.connectionState?.({ state: 'failed', code: 'AUTHENTICATION' })
        },
    }, createSocket)

    function socket(): WASocket {
        if (!ready || ready !== connection.connection) throw new TransportError('NOT_READY', 'Baileys transport is not connected')
        return ready
    }

    async function send(request: TransportDelivery, content: AnyMessageContent, hasMedia = false) {
        const current = socket()
        const original = request.quoteId === undefined ? undefined : messages.get(messageKey(request.chatId, request.quoteId))?.raw
        if (request.quoteId !== undefined && !original) throw new Error('Baileys quote is no longer available')
        const sent = await current.sendMessage(request.chatId, content, original ? { quoted: original } : undefined)
        if (socket() !== current) throw new Error('Baileys connection changed during send')
        if (!sent?.key.id) throw new Error('Baileys did not return a message ID')
        const attachment = hasMedia ? nativeMedia(sent) : undefined
        const address = attachment ? sender(sent.key, account()) : undefined
        const snapshotSource: TransportMessage | undefined = attachment ? (address && { ...address, text: attachment.text }) : normalizeText(sent, account())
        const mediaId = remember(request.chatId, sent.key.id, sent, !!attachment, account())
        if (snapshotSource?.fromMe && snapshotSource.chatId === request.chatId) {
            messages.get(messageKey(request.chatId, sent.key.id))!.snapshot = {
                id: snapshotSource.id, sender: account(), fromMe: true,
                text: snapshotSource.text,
                ...(attachment ? { media: { ...attachment.media, id: mediaId! } } : {}),
            }
        }
        return { id: sent.key.id, ...(mediaId ? { mediaId } : {}) }
    }

    function resolveTarget(target: TransportMessageTarget): WAMessage {
        const entry = messages.get(messageKey(target.chatId, target.messageId))
        const raw = entry?.raw
        if (!raw) throw new Error('Baileys target message is no longer available')
        const source = sender(raw.key, account())
        if (!source || source.chatId !== target.chatId || source.fromMe !== target.fromMe || (group.test(target.chatId) &&
            (!target.participantId || (target.participantId !== source.sender.id && target.participantId !== source.sender.phone && target.participantId !== entry?.sender?.id && target.participantId !== entry?.sender?.phone)))) {
            throw new Error('Baileys target no longer matches the requested sender')
        }
        return raw
    }

    return {
        name: 'baileys',
        get identity() { return account() },
        async start(receiver) {
            if (ingress) throw new Error('Baileys transport is already started')
            ingress = receiver
            let timer: ReturnType<typeof setTimeout> | undefined
            try {
                await new Promise<void>((resolve, reject) => {
                    rejectStartup = reject
                    timer = setTimeout(() => reject(new TransportError('STARTUP_TIMEOUT', 'Baileys transport startup timed out')), timeout)
                    void connection.connect(candidate => {
                        if (ingress !== receiver || ready === candidate) return
                        const discovered = normalizeIdentity(candidate.user?.id, candidate.user?.lid)
                        const ids = new Set([discovered?.id, discovered?.phone])
                        if (!discovered || (bot && (!ids.has(bot.id) || (bot.phone && !ids.has(bot.phone))))) {
                            const error = new TransportError(!discovered ? 'AUTHENTICATION' : 'ACCOUNT_CHANGED', !discovered ? 'Baileys did not report a valid authenticated identity' : 'Baileys account changed during reconnect')
                            reject(error)
                            logger.error({ err: error }, 'Baileys account identity validation failed')
                            // Never publish a different account into an active application session.
                            ready = undefined
                            resolveReadyIdentity = undefined
                            clearMessages()
                            receiver.invalidateGroups?.()
                            receiver.connectionState?.({ state: 'failed', code: !discovered ? 'AUTHENTICATION' : 'ACCOUNT_CHANGED' })
                            void connection.disconnect().catch(err => logger.error({ err }, 'Baileys disconnect failed'))
                            return
                        }
                        bot ??= Object.freeze(discovered)
                        clearMessages()
                        ready = candidate
                        receiver.invalidateGroups?.()
                        receiver.connectionState?.({ state: 'ready' })
                        resolve()
                    }).catch(reject)
                })
            } finally {
                clearTimeout(timer)
                if (ingress === receiver) rejectStartup = undefined
            }
        },
        async stop(error) {
            rejectStartup?.(new Error('Baileys transport startup stopped'))
            rejectStartup = undefined
            ingress = undefined
            latest = undefined
            ready = undefined
            resolveReadyIdentity = undefined
            bot = undefined
            clearMessages()
            await connection.disconnect(error)
        },
        sendText(request) {
            return send(request, { text: request.text, ...(request.mentions?.length ? { mentions: [...request.mentions] } : {}) })
        },
        sendMedia(request) {
            return send(request, mediaContent(request), true)
        },
        async downloadMedia(request) {
            const current = socket()
            const key = messageKey(request.chatId, request.messageId)
            const entry = messages.get(key)
            const observed = entry && entry.mediaId === request.media.id ? entry.raw : undefined
            const fallback = embeddedMedia.get(request.media.id)
            const raw = observed ?? (!entry && !unsupportedOriginals.has(key) && fallback?.chatId === request.chatId && fallback.messageId === request.messageId ? fallback.raw : undefined)
            if (!raw || nativeMedia(raw)?.media.kind !== request.media.kind || (!observed && !safeEmbeddedMedia(raw))) {
                throw new Error('Baileys media reference is no longer available')
            }
            const result = await download(raw, request.mode, {}, observed ? {
                reuploadRequest: current.updateMediaMessage, logger: current.logger,
            } : undefined)
            if (current !== ready || current !== connection.connection) {
                if (result instanceof Readable) result.destroy()
                throw new TransportError('NOT_READY', 'Baileys connection changed during download')
            }
            return result
        },
        async mutateMessage(request) {
            const key = resolveTarget(request).key
            const chat = { chatId: request.chatId }
            switch (request.kind) {
                case 'edit':
                    if (!key.fromMe) throw new Error('Cannot edit another sender’s Baileys message')
                    return send(chat, { edit: key, text: request.text, mentions: request.mentions ? [...request.mentions] : undefined })
                case 'delete': return send(chat, { delete: key })
                case 'reaction': return send(chat, { react: { key, text: request.text } })
                case 'pin': return send(chat, { pin: key, type: proto.PinInChat.Type.PIN_FOR_ALL, time: request.duration })
                case 'unpin': return send(chat, { pin: key, type: proto.PinInChat.Type.UNPIN_FOR_ALL })
            }
        },
        async forwardMessage(request) {
            const raw = resolveTarget(request.source)
            if (!nativeMedia(raw) && (raw.message !== normalizeMessageContent(raw.message) || !normalizeText(raw, account()))) throw new TransportUnsupportedError('forwarding this Baileys message')
            return send({ chatId: request.chatId }, { forward: raw })
        },
        async groupParticipantsUpdate(chatId, participants, action) {
            const current = socket()
            const result = await current.groupParticipantsUpdate(chatId, [...participants], action)
            if (socket() !== current) throw new Error('Baileys connection changed during participant update')
            // Baileys can return a successful RPC with failed per-participant results.
            if (result.length !== participants.length || result.some(item => item.status !== '200')) {
                throw new Error('Baileys rejected one or more participant updates')
            }
        },
        async groupSettingUpdate(chatId, setting) {
            const current = socket()
            await current.groupSettingUpdate(chatId, setting)
            if (socket() !== current) throw new Error('Baileys connection changed during group setting update')
        },
        async groupInviteCode(chatId) {
            const current = socket()
            const code = await current.groupInviteCode(chatId)
            if (socket() !== current) throw new Error('Baileys connection changed during group invite lookup')
            return code
        },
        async groupMetadata(chatId) {
            const current = socket()
            const metadata = await current.groupMetadata(chatId)
            if (socket() !== current) throw new Error('Baileys connection changed during metadata request')
            const resolveIdentity = resolveReadyIdentity
            const participants = await Promise.all(metadata.participants.map(async (participant): Promise<TransportParticipant> => {
                const identity = normalizeIdentity(participant.id, participant.id.endsWith('@lid') ? participant.phoneNumber : participant.lid)
                if (!identity || (participant.admin != null && participant.admin !== 'admin' && participant.admin !== 'superadmin')) {
                    throw new Error('Invalid Baileys group participant')
                }
                const resolved = resolveIdentity ? await resolveIdentity(identity) : identity
                return { ...resolved, role: participant.admin ?? 'member' }
            }))
            if (socket() !== current) throw new TransportError('NOT_READY', 'Baileys connection changed during metadata identity resolution')
            return { id: metadata.id, subject: metadata.subject, announce: metadata.announce, participants }
        },
    }
}
