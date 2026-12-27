import { Readable } from 'node:stream'
import makeWASocket, { DisconnectReason, downloadMediaMessage, getContentType, proto, type AnyMessageContent, jidNormalizedUser, normalizeMessageContent, type WAMessage, type WAMessageKey, type WASocket } from 'baileys'
import pino from 'pino'
import { createIdentityResolver } from './identity-resolution.js'
import { mediaContent, nativeMedia } from './normalized-media.js'
import { buildSocketConnection, type NativeAuthState, type NativePairingOptions } from './socket.js'
import { TransportError, TransportUnsupportedError } from 'yabai/transport'
import type { TransportDelivery, TransportMessageTarget, TransportAdapter, TransportIdentity, TransportIngress, TransportMessage } from 'yabai/transport'

export interface TransportOptions {
    readonly auth: NativeAuthState | Promise<NativeAuthState>
    readonly startupTimeout?: number
    readonly pairing?: NativePairingOptions
    /** Override QR rendering; pairing-code mode does not emit QR. */
    readonly onQr?: (qr: string) => void
}

const user = /^\d+@(lid|s\.whatsapp\.net)$/
const deviceUser = /^\d+(?:_\d+)?(?::\d+)?@(lid|s\.whatsapp\.net|c\.us)$/
const group = /^\d+(?:-\d+)?@g\.us$/

function canonical(value?: string | null): string | undefined {
    if (!value || !deviceUser.test(value)) return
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
    if (!jid || !key.id || key.id.length > 256 || /[\x00-\x1f\x7f]/.test(key.id)) return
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
    const logger = pino()
    let ingress: TransportIngress | undefined
    let latest: WASocket | undefined
    let ready: WASocket | undefined
    let rejectStartup: ((error: Error) => void) | undefined
    const messages = new Map<string, { raw: WAMessage; mediaId?: string; sender?: TransportIdentity }>()
    let mediaSequence = 0
    const messageKey = (chatId: string, id: string) => JSON.stringify([chatId, id])
    function remember(chatId: string, id: string, raw: WAMessage, hasMedia = false, sender?: TransportIdentity): string | undefined {
        const key = messageKey(chatId, id)
        // Repeated upserts for the same message keep a valid reference. Eviction or
        // reconnect invalidates it, even if the backend later reuses the message ID.
        const mediaId = hasMedia ? messages.get(key)?.mediaId ?? `media-${++mediaSequence}` : undefined
        messages.set(key, { raw, mediaId, sender })
        if (messages.size > 1024) messages.delete(messages.keys().next().value!)
        return mediaId
    }

    function observeSocket(socket: WASocket, active: () => boolean): void {
        latest = socket
        const receiver = ingress
        const connected = () => active() && ready === socket ? ingress : undefined
        const resolveIdentity = createIdentityResolver(socket.signalRepository?.lidMapping, canonical)
        const enrich = async <T extends Pick<TransportMessage, 'sender' | 'fromMe'>>(message: T): Promise<T> =>
            message.fromMe ? message : { ...message, sender: await resolveIdentity(message.sender) }
        socket.ev.on('connection.update', update => {
            if (latest !== socket || ingress !== receiver || update.connection !== 'close') return
            if (ready === socket) {
                ready = undefined
                messages.clear()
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
                    if (attachment) {
                        const original = sender(raw.key, account())
                        if (!original) continue
                        const source = await enrich(original)
                        if (connected() !== receiver) return
                        const mediaId = remember(source.chatId, source.id, raw, true, source.sender)!
                        batch.push({ ...source, text: attachment.text, media: { ...attachment.media, id: mediaId } })
                        continue
                    }
                    const original = normalizeText(raw, account())
                    if (!original) continue
                    const message = await enrich(original)
                    if (connected() !== receiver) return
                    remember(message.chatId, message.id, raw, false, message.sender)
                    batch.push(message)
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
        const mediaId = remember(request.chatId, sent.key.id, sent, hasMedia && !!nativeMedia(sent))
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
                            messages.clear()
                            receiver.invalidateGroups?.()
                            receiver.connectionState?.({ state: 'failed', code: !discovered ? 'AUTHENTICATION' : 'ACCOUNT_CHANGED' })
                            void connection.disconnect().catch(err => logger.error({ err }, 'Baileys disconnect failed'))
                            return
                        }
                        bot ??= Object.freeze(discovered)
                        messages.clear()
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
            bot = undefined
            messages.clear()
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
            const entry = messages.get(messageKey(request.chatId, request.messageId))
            if (!entry || entry.mediaId !== request.media.id || nativeMedia(entry.raw)?.media.kind !== request.media.kind) {
                throw new Error('Baileys media reference is no longer available')
            }
            const result = await download(entry.raw, request.mode, {}, {
                reuploadRequest: current.updateMediaMessage, logger: current.logger,
            })
            if (current !== connection.connection) {
                if (result instanceof Readable) result.destroy()
                throw new Error('Baileys connection changed during download')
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
            return { id: metadata.id, subject: metadata.subject, announce: metadata.announce,
                participants: metadata.participants.map(participant => {
                    const identity = normalizeIdentity(participant.id, participant.id.endsWith('@lid') ? participant.phoneNumber : participant.lid)
                    if (!identity || (participant.admin != null && participant.admin !== 'admin' && participant.admin !== 'superadmin')) {
                        throw new Error('Invalid Baileys group participant')
                    }
                    return { ...identity, role: participant.admin ?? 'member' }
                }),
            }
        },
    }
}
