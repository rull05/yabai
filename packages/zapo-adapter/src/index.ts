import { Readable } from 'node:stream'
import type { ReadableStream as NodeWebStream } from 'node:stream/web'
import { fileURLToPath } from 'node:url'
import { TransportError, TransportUnsupportedError } from 'yabai/transport'
import type { TransportAdapter, TransportDelivery, TransportForward, TransportIdentity, TransportIngress, TransportInteractiveSend, TransportMediaSend, TransportMessage, TransportMessageSnapshot, TransportMessageTarget, TransportMutation, TransportPairingOptions, TransportParticipant, TransportText } from 'yabai/transport'

import { forwardPayload, messageContent, unwrapContent, type InboundContent } from './normalized.js'
import { interactivePayload } from './interactive.js'

import type {
    Logger, LogLevel, Proto, WaClient, WaClientEventMap, WaGroupEventParticipant,
    WaGroupParticipant, WaIncomingMessageEvent, WaIncomingMessageKey, WaMessageKey, WaSendMessageContent, WaSendMessageOptions, WaStore,
} from 'zapo-js'

// Retain the adapter's type export names, backed by the SDK declarations.
export type ZapoMessageKey = WaIncomingMessageKey
export type ZapoMessageEvent = WaIncomingMessageEvent
export type ZapoGroupParticipant = WaGroupParticipant | WaGroupEventParticipant
export type ZapoEvents = WaClientEventMap
export type ZapoTextBody = Required<Pick<Proto.IMessage, 'conversation'>>
export type ZapoSendOptions = WaSendMessageOptions
export type ZapoClient = WaClient
export type ZapoAuthStore = WaStore
export type ZapoLogLevel = LogLevel
export type ZapoLogger = Logger
export interface TransportOptions {
    /** Native Zapo logger. Silent unless explicitly supplied. */
    readonly logger?: ZapoLogger
    /** Caller selects and configures storage; the adapter never destroys it. */
    readonly auth: ZapoAuthStore
    /** Stable native session key. Defaults to "yabai". */
    readonly sessionId?: string
    readonly startupTimeout?: number
    readonly pairing?: TransportPairingOptions
    /** Render the native QR yourself when not using pairing codes. */
    readonly onQr?: (qr: string) => void
    /** Receives asynchronous ingress errors, never unhandled promise rejections. */
    readonly onError?: (error: unknown) => void
}

// Prevent two active native clients from using the same store/session object.
const owners = new WeakMap<ZapoAuthStore, Set<string>>()
const group = /^\d+(?:-\d+)?@g\.us$/
const validId = (id: unknown): id is string => typeof id === 'string' && id.length > 0 && id.length <= 256 && !/[\x00-\x1f\x7f]/.test(id)
function canonical(value: unknown): string | undefined {
    if (typeof value !== 'string') return
    const match = /^(\d+)(?:_\d+)?(?::\d+)?@(lid|s\.whatsapp\.net|c\.us)$/.exec(value)
    if (match) return `${match[1]}@${match[2] === 'c.us' ? 's.whatsapp.net' : match[2]}`
}
function identity(...values: unknown[]): TransportIdentity | undefined {
    let lid: string | undefined, phone: string | undefined
    for (const value of values) {
        if (value == null || value === '') continue
        const id = canonical(value)
        if (!id) return
        if (id.endsWith('@lid')) { if (lid && lid !== id) return; lid = id }
        else { if (phone && phone !== id) return; phone = id }
    }
    return lid ? { id: lid, ...(phone ? { phone } : {}) } : phone ? { id: phone } : undefined
}
function same(a: TransportIdentity, b: TransportIdentity): boolean {
    // A shared alias cannot excuse a conflicting alias of the same kind.
    const al = a.id.endsWith('@lid') ? a.id : undefined, bl = b.id.endsWith('@lid') ? b.id : undefined
    const ap = a.phone ?? (al ? undefined : a.id), bp = b.phone ?? (bl ? undefined : b.id)
    if ((al && bl && al !== bl) || (ap && bp && ap !== bp)) return false
    return !!((al && al === bl) || (ap && ap === bp))
}
interface Forwardable {
    readonly body: Proto.IMessage
    readonly score: number
    readonly mentions?: readonly string[]
}
interface Observed {
    readonly forwardable?: Forwardable
    readonly snapshot: TransportMessageSnapshot
    readonly expiresAt?: number
    readonly nativeMedia?: Proto.IMessage
    readonly nativeSelection?: Proto.IMessage
    readonly nativeParticipant: string
    /** Sent media can be targeted before its native payload is observed. */
    readonly targetOnly?: boolean
}
interface Session {
    readonly ingress: TransportIngress
    readonly remove: (() => void)[]
    readonly observed: Map<string, Observed>
    readonly embedded: Map<string, { chatId: string; messageId: string; content: InboundContent; expiresAt?: number }>
    readonly unsupported: Set<string>
    readonly queue: ZapoMessageEvent[]
    client?: ZapoClient
    ready: boolean
    dispatching: boolean
    accepting: boolean
    failed: boolean
    bot?: TransportIdentity
    reject?: (error: Error) => void
    cleanup?: Promise<void>
}
const keyFor = (chat: string, id: string) => JSON.stringify([chat, id])
const authenticationReasons = new Set(['stream_error_device_removed', 'stream_error_force_logout', 'failure_locked', 'failure_not_authorized', 'failure_banned', 'primary_identity_key_change', 'stream_error_replaced'])

export function createTransport(options: TransportOptions): TransportAdapter {
    const { auth } = options
    const sessionId = options.sessionId ?? 'yabai'
    if (!auth || typeof auth.session !== 'function' || typeof auth.destroy !== 'function' || typeof auth.destroyCaches !== 'function') throw new TypeError('Zapo auth must be a store returned by createStore()')
    if (typeof sessionId !== 'string' || !sessionId.trim()) throw new TypeError('Invalid Zapo session ID')
    let ownedClient: ZapoClient | undefined
    const timeout = options.startupTimeout ?? 120_000
    if (!Number.isInteger(timeout) || timeout < 1 || timeout > 300_000) throw new RangeError('Invalid Zapo startup timeout')
    if (options.pairing && !/^\d+$/.test(options.pairing.number)) throw new TypeError('Zapo pairing number must contain digits only')
    let mediaSequence = 0
    let current: Session | undefined
    function report(error: unknown): void {
        try { options.logger?.error('Zapo adapter ingress failed', { error }) } catch { /* loggers cannot break lifecycle */ }
        try { options.onError?.(error) } catch { /* observers cannot break lifecycle */ }
    }
    function diagnostic(reason: string, inGroup: boolean, shape?: { wrappers: string[]; types: string[] }): void {
        // Never print message text, identifiers, raw payloads or auth data here.
        try { options.logger?.debug('Zapo adapter ingress', { reason, inGroup, ...(shape ? { wrappers: shape.wrappers, contentTypes: shape.types } : {}) }) } catch { /* optional diagnostics */ }
    }
    function active(session: Session): boolean { return current === session && session.ready && !session.failed }
    function ready(): Session {
        if (!current || !active(current)) throw new TransportError('NOT_READY', 'Zapo transport is not connected')
        return current
    }
    function assertActive(session: Session): void {
        if (!active(session)) throw new TransportError('NOT_READY', 'Zapo transport changed during operation')
    }
    function account(session: Session): TransportIdentity {
        if (!session.bot) throw new TransportError('NOT_READY', 'Zapo account identity is not available before startup')
        return session.bot
    }
    function remember(session: Session, chatId: string, observed: Observed): void {
        const key = keyFor(chatId, observed.snapshot.id)
        session.unsupported.delete(key)
        session.observed.delete(key)
        session.observed.set(key, observed)
        if (session.observed.size > 1024) session.observed.delete(session.observed.keys().next().value!)
    }
    function markUnsupported(session: Session, key: string): void {
        session.observed.delete(key)
        session.unsupported.add(key)
        if (session.unsupported.size > 1024) session.unsupported.delete(session.unsupported.values().next().value!)
    }
    function lookup(session: Session, key: string): Observed | undefined {
        const original = session.observed.get(key)
        if (original?.expiresAt !== undefined && original.expiresAt <= Date.now()) {
            markUnsupported(session, key)
            return
        }
        return original
    }
    function quoted(session: Session, source: TransportMessage, context?: Proto.IContextInfo, expiresAt?: number): TransportMessageSnapshot | undefined {
        if (!context || !validId(context.stanzaId) || context.stanzaId === source.id || !context.quotedMessage) return
        if (context.remoteJid && (group.test(source.chatId) ? context.remoteJid : canonical(context.remoteJid)) !== source.chatId) return
        const claimed = identity(context.participant)
        const cached = lookup(session, keyFor(source.chatId, context.stanzaId))
        if (cached) return !cached.targetOnly && (!context.participant || (claimed && same(claimed, cached.snapshot.sender))) ? cached.snapshot : undefined
        if (!claimed || session.unsupported.has(keyFor(source.chatId, context.stanzaId))) return
        const normalized = unwrapContent(context.quotedMessage, { allowEphemeral: false })
        const content = messageContent(normalized.body, `media-${++mediaSequence}`, normalized.nativeEnvelope)
        if (!content || content.context?.expiration) return
        const bot = account(session)
        const fromMe = same(claimed, bot)
        const peer = source.fromMe ? identity(source.chatId) : source.sender
        if (!fromMe && !group.test(source.chatId) && (!peer || !same(peer, claimed))) return
        if (content.media) {
            session.embedded.set(content.media.id, { chatId: source.chatId, messageId: context.stanzaId, content, expiresAt })
            if (session.embedded.size > 1024) session.embedded.delete(session.embedded.keys().next().value!)
        }
        return { id: context.stanzaId, sender: fromMe ? bot : !group.test(source.chatId) && peer ? peer : claimed, fromMe, text: content.text, ...(content.media ? { media: content.media } : {}), ...(content.selection ? { selection: content.selection } : {}) }
    }
    function receive(session: Session, event: ZapoMessageEvent): void {
        if (!active(session)) return
        const { key } = event
        if (!key || !validId(key.id) || key.isBroadcast || key.isNewsletter || typeof key.fromMe !== 'boolean') return
        const inGroup = group.test(key.remoteJid)
        const chatId = inGroup ? key.remoteJid : canonical(key.remoteJid)
        if (!chatId) return
        const bot = account(session)
        // Some group stanzas carry sender aliases in sender_pn/sender_lid rather
        // than participant_pn/participant_lid. Only use group sender attributes;
        // do not treat the group chat address or recipient as a sender alias.
        const attrs = event.rawNode?.attrs
        const sender = key.fromMe ? bot : inGroup
            ? identity(key.participant, key.participantAlt, attrs?.participant,
                attrs?.participant_pn, attrs?.participant_lid, attrs?.sender_pn, attrs?.sender_lid)
            : identity(key.remoteJid, key.remoteJidAlt)
        if (!sender || (!key.fromMe && same(sender, bot))) {
            diagnostic('invalid or conflicting sender identity', inGroup)
            return
        }
        const normalized = unwrapContent(event.message, {
            allowEphemeral: true,
            // Device-sent envelopes are self-device echoes, not claims about
            // another sender. Check a supplied destination against the chat.
            allowDeviceSent: destination => key.fromMe && (!destination ||
                (inGroup ? destination === chatId : canonical(destination) === chatId ||
                    (canonical(destination) !== undefined && canonical(destination) === canonical(key.remoteJidAlt)))),
        })
        const body = normalized.body
        const reaction = body?.reactionMessage
        if (reaction) {
            // Do not dispatch an expired reaction from an ephemeral envelope.
            const ttl = event.expirationSeconds
            if (ttl && ((event.timestampSeconds ?? Date.now() / 1000) + ttl) * 1000 <= Date.now()) return
            const target = reaction.key
            if (validId(target?.id) && typeof reaction.text === 'string' && (!target?.remoteJid || (inGroup ? target.remoteJid : canonical(target.remoteJid)) === chatId)) {
                session.ingress.reaction({ id: key.id, chatId, sender, fromMe: key.fromMe, text: reaction.text, targetId: target.id })
            }
            return
        }
        const content = messageContent(body, `media-${++mediaSequence}`, normalized.nativeEnvelope)
        const ttl = event.expirationSeconds || content?.context?.expiration
        const expiresAt = ttl ? (event.timestampSeconds ?? Date.now() / 1000) * 1000 + ttl * 1000 : undefined
        if (!content || (expiresAt !== undefined && expiresAt <= Date.now())) {
            diagnostic(content ? 'message already expired' : 'unsupported message content', inGroup, normalized)
            const cacheKey = keyFor(chatId, key.id)
            if (!session.observed.has(cacheKey)) markUnsupported(session, cacheKey)
            return
        }
        const snapshot: TransportMessageSnapshot = { id: key.id, sender, fromMe: key.fromMe, text: content.text, ...(content.media ? { media: content.media } : {}), ...(content.selection ? { selection: content.selection } : {}), ...(typeof event.pushName === 'string' ? { pushName: event.pushName } : {}) }
        const mentioned = content.context?.mentionedJid
        const mentions = Array.isArray(mentioned) ? [...new Set(mentioned.map(canonical).filter((id): id is string => !!id))] : undefined
        const source: TransportMessage = { ...snapshot, chatId, ...(mentions?.length ? { mentions } : {}) }
        const original = quoted(session, source, content.context, expiresAt)
        // Never forward known disappearing content, even before expiration.
        const payload = expiresAt === undefined && !normalized.wrappers.includes('ephemeralMessage')
            ? forwardPayload(body, content) : undefined
        const score = content.context?.forwardingScore
        const forwardable = payload ? { body: payload,
            score: typeof score === 'number' && Number.isInteger(score) && score >= 0 && score <= 0xffffffff ? score : 0,
            mentions } : undefined
        // An embedded quote is never entered into the observed-message cache.
        remember(session, chatId, { snapshot, expiresAt, forwardable, nativeMedia: content.nativeMedia, nativeSelection: content.nativeSelection, nativeParticipant: canonical(inGroup ? key.participant ?? attrs?.participant : key.fromMe ? bot.id : key.remoteJid) ?? sender.id })
        diagnostic('text accepted for dispatch', inGroup, normalized)
        void session.ingress.receive({ ...source, ...(original ? { quoted: original } : {}) }).catch(report)
    }
    function dispatch(session: Session, event: ZapoMessageEvent): void { try { receive(session, event) } catch (error) { report(error) } }
    async function cleanup(session: Session): Promise<void> {
        if (session.cleanup) return session.cleanup
        session.ready = false; session.dispatching = false; session.accepting = false; session.queue.length = 0; session.observed.clear(); session.embedded.clear(); session.unsupported.clear()
        session.reject?.(new TransportError('NOT_READY', 'Zapo startup cancelled'))
        const task = Promise.resolve().then(async () => {
            const errors: unknown[] = []
            for (const remove of session.remove.splice(0)) {
                try { remove() }
                catch (error) { session.remove.push(remove); errors.push(error) }
            }
            try {
                await session.client?.disconnect()
                session.client = undefined
            } catch (error) { errors.push(error) }
            if (errors.length === 1) throw errors[0]
            if (errors.length) throw new AggregateError(errors, 'Zapo cleanup failed')
        })
        session.cleanup = task
        try {
            await task
            const sessions = owners.get(auth)
            sessions?.delete(sessionId)
            if (sessions?.size === 0) owners.delete(auth)
            if (current === session) current = undefined
        }
        catch (error) { session.cleanup = undefined; throw error }
    }
    function sendOptions(session: Session, { chatId, quoteId, mentions }: TransportDelivery): WaSendMessageOptions {
        if (!(group.test(chatId) || canonical(chatId) === chatId) || (quoteId !== undefined && !validId(quoteId)) ||
            mentions?.some(id => canonical(id) !== id)) throw new TypeError('Invalid Zapo delivery')
        const original = quoteId === undefined ? undefined : lookup(session, keyFor(chatId, quoteId))
        if (quoteId !== undefined && (!original || original.targetOnly)) throw new TransportUnsupportedError('quote of an unobserved Zapo message')
        return {
            ...(mentions?.length ? { contextInfo: { mentionedJids: mentions } } : {}),
            ...(original ? { quote: { id: original.snapshot.id, remoteJid: chatId, participant: original.nativeParticipant,
                message: original.nativeMedia ?? original.nativeSelection ?? { conversation: original.snapshot.text } } } : {}),
        }
    }
    function mutationTarget(session: Session, request: TransportMessageTarget): { original: Observed; target: WaMessageKey } {
        const { chatId, messageId, fromMe, participantId } = request
        const inGroup = group.test(chatId)
        if (!(inGroup || canonical(chatId) === chatId) || !validId(messageId) || typeof fromMe !== 'boolean') {
            throw new TypeError('Invalid Zapo message target')
        }
        const original = lookup(session, keyFor(chatId, messageId))
        if (!original) throw new TransportUnsupportedError('unknown or expired Zapo message target')
        const { sender } = original.snapshot
        if (original.snapshot.fromMe !== fromMe || (inGroup &&
            (!participantId || (participantId !== sender.id && participantId !== sender.phone)))) {
            throw new Error('Zapo target no longer matches the requested sender')
        }
        return { original, target: { remoteJid: chatId, id: messageId, fromMe,
            ...(inGroup ? { participant: original.nativeParticipant } : {}) } }
    }
    return {
        name: 'zapo',
        get identity() { return account(ready()) },
        async start(ingress) {
            if (current || owners.get(auth)?.has(sessionId)) throw new TransportError('STARTUP_FAILED', 'Zapo auth session is already owned by a transport')
            const session: Session = { ingress, remove: [], observed: new Map(), embedded: new Map(), unsupported: new Set(), queue: [], ready: false, dispatching: false, accepting: true, failed: false }
            current = session
            const sessions = owners.get(auth) ?? new Set<string>()
            sessions.add(sessionId); owners.set(auth, sessions)
            let opened = false, connected = false, pairingPending = false, pairingIssued = false
            let timer: ReturnType<typeof setTimeout> | undefined
            try {
                await new Promise<void>((resolve, reject) => {
                    session.reject = reject
                    const fail = (error: Error) => { session.failed = true; reject(error) }
                    timer = setTimeout(() => fail(new TransportError('STARTUP_TIMEOUT', 'Zapo startup timed out')), timeout)
                    void (async () => {
                        if (!ownedClient) {
                            const { WaClient, createNoopLogger } = await import('zapo-js')
                            if (!session.accepting || session.failed) return
                            ownedClient = new WaClient({ store: auth, sessionId }, options.logger ?? createNoopLogger())
                        }
                        if (!session.accepting || session.failed) return
                        const client = ownedClient
                        session.client = client
                        if (client.getState().connected) throw new Error('Zapo client is already connected')
                        const finish = () => {
                            if (!session.accepting || session.failed || !opened || !connected || session.ready) return
                            const credentials = client.getCredentials()
                            const bot = identity(credentials?.meJid, credentials?.meLid)
                            if (!bot) { fail(new TransportError('AUTHENTICATION', 'Zapo did not provide a valid account identity')); return }
                            session.bot = Object.freeze(bot); session.ready = true; resolve()
                        }
                        const on_connection: ZapoEvents['connection'] = event => {
                            if (!session.accepting || session.failed) return
                            if (event.status === 'open') {
                                if (session.ready) {
                                    const credentials = client.getCredentials()
                                    const bot = identity(credentials?.meJid, credentials?.meLid)
                                    if (!bot || !same(bot, account(session))) {
                                        session.failed = true; session.ready = false; session.observed.clear(); session.embedded.clear(); session.unsupported.clear()
                                        ingress.connectionState?.({ state: 'failed', code: 'ACCOUNT_CHANGED' })
                                    }
                                } else { opened = true; try { finish() } catch (error) { fail(new TransportError('STARTUP_FAILED', 'Zapo account discovery failed', { cause: error })) } }
                                return
                            }
                            const code = event.isLogout || authenticationReasons.has(event.reason) ? 'AUTHENTICATION' : 'CONNECTION_LOST'
                            if (!session.ready) {
                                opened = false
                                // Native post-pair/force-login recovery may emit a close before open.
                                if (code === 'AUTHENTICATION' || !['stream_error_force_login', 'failure_client_too_old'].includes(event.reason)) fail(new TransportError(code, 'Zapo connection closed during startup'))
                                return
                            }
                            session.failed = true; session.ready = false; session.observed.clear(); session.embedded.clear(); session.unsupported.clear(); session.queue.length = 0
                            ingress.connectionState?.({ state: 'failed', code })
                        }
                        client.on('connection', on_connection); session.remove.push(() => { client.off('connection', on_connection) })
                        const requestPairing = (refresh: boolean) => {
                            if (!session.accepting || session.failed || session.ready || !options.pairing || pairingPending || (!refresh && pairingIssued)) return
                            pairingPending = true
                            const pairing = options.pairing
                            void Promise.resolve().then(() => session.accepting && !session.failed && !session.ready ? client.auth.requestPairingCode(pairing.number) : undefined).then(code => {
                                if (code !== undefined && session.accepting && !session.failed && !session.ready) {
                                    pairingIssued = true
                                    try { pairing.onCode?.(code) } catch (error) { report(error) }
                                }
                            }).catch(error => { if (session.accepting && !session.failed && !session.ready) fail(new TransportError('AUTHENTICATION', 'Zapo pairing failed', { cause: error })) }).finally(() => { pairingPending = false })
                        }
                        // Zapo emits a QR on the first pair-device stanza. The
                        // pairing-required event can instead arrive later on refresh.
                        // QR rotation must not replace an already-issued pairing code.
                        const on_auth_qr: ZapoEvents['auth_qr'] = ({ qr }) => {
                            if (!session.accepting || session.failed || session.ready) return
                            if (options.pairing) requestPairing(false)
                            else try { options.onQr?.(qr) } catch (error) { report(error) }
                        }
                        client.on('auth_qr', on_auth_qr); session.remove.push(() => { client.off('auth_qr', on_auth_qr) })
                        const on_auth_pairing_required: ZapoEvents['auth_pairing_required'] = () => requestPairing(true)
                        client.on('auth_pairing_required', on_auth_pairing_required); session.remove.push(() => { client.off('auth_pairing_required', on_auth_pairing_required) })
                        const on_message: ZapoEvents['message'] = event => {
                            if (!session.accepting || session.failed) return
                            if (!session.dispatching) {
                                if (session.queue.length < 128) session.queue.push(event)
                                else report(new Error('Zapo startup message queue full'))
                            } else dispatch(session, event)
                        }
                        client.on('message', on_message); session.remove.push(() => { client.off('message', on_message) })
                        const on_group: ZapoEvents['group'] = event => {
                            if (!active(session) || !session.dispatching || !event.groupJid || !group.test(event.groupJid)) return
                            try {
                                ingress.invalidateGroup(event.groupJid)
                                if (event.action === 'add' || event.action === 'remove') {
                                    const ids = [...new Set((event.participants ?? []).map(p => identity(p.jid, p.lidJid, p.phoneJid)).filter((p): p is TransportIdentity => !!p).map(p => p.id))]
                                    if (ids.length) ingress.membership(event.groupJid, event.action, ids)
                                }
                            } catch (error) { report(error) }
                        }
                        client.on('group', on_group); session.remove.push(() => { client.off('group', on_group) })
                        void Promise.resolve().then(() => session.accepting && !session.failed ? client.connect() : undefined).then(() => { connected = true; finish() }).catch(error => fail(new TransportError('STARTUP_FAILED', 'Zapo connect failed', { cause: error })))
                    })().catch(error => fail(new TransportError('STARTUP_FAILED', 'Zapo client initialization failed; ensure zapo-js is installed', { cause: error })))
                })
                // Core binds identity after start resolves. Deliver early messages only afterward.
                setImmediate(() => {
                    if (!active(session)) return
                    const queued = session.queue.splice(0)
                    session.dispatching = true
                    for (const event of queued) dispatch(session, event)
                })
            } catch (error) {
                try { await cleanup(session) } catch (failure) { throw new AggregateError([error, failure], 'Zapo startup and cleanup failed') }
                throw error
            } finally { clearTimeout(timer); session.reject = undefined }
        },
        async stop() { if (current) await cleanup(current) },
        async sendText(request: TransportText) {
            const session = ready()
            const { chatId, text } = request
            if (typeof text !== 'string') throw new TypeError('Invalid Zapo text delivery')
            const result = await session.client!.message.send(chatId, { type: 'text', text }, sendOptions(session, request))
            assertActive(session)
            if (!validId(result.id) || result.ack?.error) throw new Error('Zapo did not acknowledge the message')
            if (!lookup(session, keyFor(chatId, result.id))) remember(session, chatId, {
                snapshot: { id: result.id, sender: account(session), text, fromMe: true }, nativeParticipant: account(session).id,
                forwardable: { body: { conversation: text }, score: 0, mentions: request.mentions },
            })
            return { id: result.id }
        },
        async sendInteractive(request: TransportInteractiveSend) {
            const session = ready()
            const body = interactivePayload(request)
            const result = await session.client!.message.send(request.chatId, body, sendOptions(session, request))
            assertActive(session)
            if (!validId(result.id) || result.ack?.error) throw new Error('Zapo did not acknowledge the interactive message')
            // The SDK adds native delivery context and does not return the final
            // protobuf. Retain a mutation target, not a fabricated quote or text.
            if (!lookup(session, keyFor(request.chatId, result.id))) remember(session, request.chatId, {
                snapshot: { id: result.id, sender: account(session), fromMe: true, text: request.text },
                nativeParticipant: account(session).id, targetOnly: true,
            })
            return { id: result.id }
        },
        async mutateMessage(request: TransportMutation) {
            const session = ready()
            const { original, target } = mutationTarget(session, request)
            let body: WaSendMessageContent
            let nativeOptions: WaSendMessageOptions = {}
            switch (request.kind) {
                case 'edit':
                    if (!target.fromMe) throw new Error('Cannot edit another sender’s Zapo message')
                    if (original.targetOnly || original.snapshot.media || original.snapshot.selection) throw new TransportUnsupportedError('editing non-text Zapo messages')
                    if (typeof request.text !== 'string') throw new TypeError('Invalid Zapo edit text')
                    body = { type: 'text', text: request.text }
                    nativeOptions = { ...sendOptions(session, { chatId: request.chatId, mentions: request.mentions }), editKey: target }
                    break
                case 'delete': body = { type: 'revoke', target }; break
                case 'reaction':
                    if (typeof request.text !== 'string') throw new TypeError('Invalid Zapo reaction text')
                    body = { type: 'reaction', target, emoji: request.text }; break
                case 'pin':
                    if (![86400, 604800, 2592000].includes(request.duration)) throw new TypeError('Invalid Zapo pin duration')
                    body = { type: 'pin', target, durationSecs: request.duration }; break
                case 'unpin': body = { type: 'unpin', target }; break
                default: throw new TransportUnsupportedError('Zapo message mutation')
            }
            const result = await session.client!.message.send(request.chatId, body, nativeOptions)
            assertActive(session)
            if (!validId(result.id) || result.ack?.error) throw new Error('Zapo did not acknowledge the mutation')
            const cacheKey = keyFor(request.chatId, request.messageId)
            // Do not overwrite a more recent native observation while awaiting the ACK.
            if (lookup(session, cacheKey) === original) {
                if (request.kind === 'delete') markUnsupported(session, cacheKey)
                else if (request.kind === 'edit') remember(session, request.chatId, {
                    ...original, snapshot: { ...original.snapshot, text: request.text },
                    forwardable: original.forwardable ? { ...original.forwardable,
                        body: { conversation: request.text }, mentions: request.mentions } : undefined,
                })
            }
            return { id: result.id }
        },
        async forwardMessage(request: TransportForward) {
            const session = ready()
            const { chatId } = request
            if (!(group.test(chatId) || canonical(chatId) === chatId)) throw new TypeError('Invalid Zapo forwarding destination')
            const { original } = mutationTarget(session, request.source)
            const payload = original.forwardable
            if (!payload || original.targetOnly || original.expiresAt !== undefined || original.snapshot.media?.viewOnce) {
                throw new TransportUnsupportedError('forwarding this Zapo message')
            }
            const score = Math.min(payload.score + 1, 0xffffffff)
            const result = await session.client!.message.send(chatId, payload.body, {
                forward: { score }, ...(payload.mentions?.length ? { mentions: payload.mentions } : {}),
            })
            assertActive(session)
            if (!validId(result.id) || result.ack?.error) throw new Error('Zapo did not acknowledge the forward')
            // Do not overwrite a native echo or reuse the source media handle.
            if (!lookup(session, keyFor(chatId, result.id))) remember(session, chatId, {
                snapshot: { id: result.id, sender: account(session), fromMe: true, text: original.snapshot.text },
                nativeParticipant: account(session).id,
                ...(original.snapshot.media ? { targetOnly: true } : { forwardable: { ...payload, score } }),
            })
            return { id: result.id }
        },
        async downloadMedia({ chatId, messageId, media, mode }) {
            const session = ready()
            const cached = lookup(session, keyFor(chatId, messageId))
            const embedded = session.embedded.get(media.id)
            let native: Proto.IMessage | undefined
            if (cached?.snapshot.media?.id === media.id && cached.snapshot.media.kind === media.kind) {
                native = cached.nativeMedia
            } else if (embedded && embedded.chatId === chatId && embedded.messageId === messageId &&
                embedded.content.media?.kind === media.kind && !session.unsupported.has(keyFor(chatId, messageId))) {
                if (embedded.expiresAt === undefined || embedded.expiresAt > Date.now()) native = embedded.content.nativeMedia
            }
            if (!native) throw new TransportUnsupportedError('unknown or expired Zapo media')
            const client = session.client!.message
            if (mode === 'buffer') {
                const bytes = await client.downloadBytes(native)
                assertActive(session)
                return Buffer.from(bytes)
            }
            if (mode !== 'stream') throw new TypeError('Invalid Zapo download mode')
            const stream = await client.download(native)
            if (!active(session)) stream.destroy()
            assertActive(session)
            return stream
        },
        async sendMedia(request: TransportMediaSend) {
            const session = ready()
            const options = sendOptions(session, request)
            const { source, kind, caption, fileName } = request
            const defaults = { image: 'image/jpeg', video: 'video/mp4', audio: 'audio/mpeg', sticker: 'image/webp', document: 'application/octet-stream' }
            if (!Object.hasOwn(defaults, kind) || (fileName !== undefined && kind !== 'document') ||
                (caption !== undefined && (kind === 'audio' || kind === 'sticker'))) throw new TransportUnsupportedError('Zapo media fields')
            let media: Buffer | Readable | string
            let fetched: Readable | undefined
            if (Buffer.isBuffer(source)) media = source
            else if ('stream' in source) media = source.stream
            else {
                const url = String(source.url)
                if (/^https?:\/\//i.test(url)) {
                    const response = await fetch(url)
                    if (!response.ok || !response.body) {
                        await response.body?.cancel()
                        throw new Error('Zapo media source request failed: ' + response.status)
                    }
                    media = fetched = Readable.fromWeb(response.body as NodeWebStream<Uint8Array>)
                } else media = url.startsWith('file:') ? fileURLToPath(url) : url
            }
            try {
                assertActive(session)
                const result = await session.client!.message.send(request.chatId, {
                    type: kind, media, mimetype: request.mimetype ?? defaults[kind], caption, fileName,
                }, options)
                assertActive(session)
                if (!validId(result.id) || result.ack?.error) throw new Error('Zapo did not acknowledge the media')
                // Native send only returns an acknowledgement, not the media protobuf.
                // Retain a target reference without fabricating a quote/download payload.
                if (!lookup(session, keyFor(request.chatId, result.id))) remember(session, request.chatId, {
                    snapshot: { id: result.id, sender: account(session), fromMe: true, text: caption ?? '' },
                    nativeParticipant: account(session).id, targetOnly: true,
                })
                return { id: result.id }
            } finally { fetched?.destroy() }
        },
        async groupParticipantsUpdate(chatId, participants, action) {
            const session = ready()
            if (typeof chatId !== 'string' || !group.test(chatId) || !Array.isArray(participants) || participants.length === 0 ||
                participants.some(id => typeof id !== 'string' || canonical(id) !== id) ||
                new Set(participants).size !== participants.length) throw new TypeError('Invalid Zapo group participant update')
            const requested = [...participants]
            const native = session.client!.group
            const operation = action === 'add' ? native.addParticipants
                : action === 'remove' ? native.removeParticipants
                : action === 'promote' ? native.promoteParticipants
                : action === 'demote' ? native.demoteParticipants : undefined
            if (!operation) throw new TypeError('Invalid Zapo group participant action')
            const results = await operation.call(native, chatId, requested)
            assertActive(session)
            // An IQ may succeed despite a rejected participant. Match each outcome
            // to exactly one requested identity, including a server-provided PN alias.
            // Do not infer a PN from a LID or treat missing outcomes as success.
            if (!Array.isArray(results) || results.length !== requested.length) throw new Error('Zapo returned incomplete group participant results')
            const requestedIds = new Set(requested)
            const remaining = new Set(requestedIds)
            for (const result of results) {
                if (!result || result.status !== 'ok' || result.code !== 200) throw new Error('Zapo rejected one or more participant updates')
                const resolved = identity(result.jid, result.phoneNumber)
                if (!resolved) throw new Error('Invalid Zapo group participant result identity')
                const matches = [resolved.id, resolved.phone].filter((id): id is string => !!id && requestedIds.has(id))
                if (matches.length !== 1 || !remaining.has(matches[0])) throw new Error('Zapo returned mismatched group participant results')
                remaining.delete(matches[0])
            }
            if (remaining.size) throw new Error('Zapo returned incomplete group participant results')
        },
        async groupSettingUpdate(chatId, setting) {
            const session = ready()
            if (typeof chatId !== 'string' || !group.test(chatId)) throw new TypeError('Invalid Zapo group address')
            const native = session.client!.group
            switch (setting) {
                case 'announcement': await native.setSetting(chatId, 'announcement', true); break
                case 'not_announcement': await native.setSetting(chatId, 'announcement', false); break
                case 'locked': await native.setSetting(chatId, 'restrict', true); break
                case 'unlocked': await native.setSetting(chatId, 'restrict', false); break
                default: throw new TypeError('Invalid Zapo group setting')
            }
            assertActive(session)
        },
        async groupInviteCode(chatId) {
            const session = ready()
            if (typeof chatId !== 'string' || !group.test(chatId)) throw new TypeError('Invalid Zapo group address')
            const code = await session.client!.group.queryInviteCode(chatId)
            assertActive(session)
            if (typeof code !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(code)) throw new Error('Invalid Zapo group invite code')
            return code
        },
        async groupMetadata(chatId) {
            const session = ready()
            const data = await session.client!.group.queryGroupMetadata(chatId)
            assertActive(session)
            if (data.jid !== chatId || !group.test(data.jid)) throw new Error('Zapo returned mismatched group metadata')
            const participants: TransportParticipant[] = data.participants.map(p => {
                const id = identity(p.jid, p.lid, p.phoneNumber)
                if (!id) throw new Error('Invalid Zapo group participant identity')
                return { ...id, role: p.isSuperAdmin ? 'superadmin' : p.isAdmin ? 'admin' : 'member' }
            })
            return { id: data.jid, subject: data.subject, announce: data.announce, participants }
        },
    }
}
