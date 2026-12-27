import { TransportError, TransportUnsupportedError } from 'yabai/transport'
import type { TransportAdapter, TransportIdentity, TransportIngress, TransportMessage, TransportMessageSnapshot, TransportPairingOptions, TransportParticipant, TransportText } from 'yabai/transport'

/** Structural subset of Zapo 1.14 used internally by the adapter. */
export interface ZapoMessageKey {
    readonly id: string
    readonly remoteJid: string
    readonly fromMe: boolean
    readonly participant?: string
    readonly remoteJidAlt?: string
    readonly participantAlt?: string
    readonly isBroadcast: boolean
    readonly isNewsletter: boolean
}
export interface ZapoMessageEvent {
    readonly key: ZapoMessageKey
    readonly message?: unknown
    readonly pushName?: string
    readonly expirationSeconds?: number
}
export interface ZapoGroupParticipant {
    readonly jid?: string
    readonly lid?: string
    readonly lidJid?: string
    readonly phoneNumber?: string
    readonly phoneJid?: string
    readonly isAdmin?: boolean
    readonly isSuperAdmin?: boolean
}
export interface ZapoEvents {
    connection: (event: { readonly status: 'open' | 'close'; readonly reason: string; readonly isLogout: boolean }) => void
    auth_qr: (event: { readonly qr: string; readonly ttlMs: number }) => void
    auth_pairing_required: (event: { readonly forceManual: boolean }) => void
    message: (event: ZapoMessageEvent) => void
    group: (event: { readonly groupJid?: string; readonly action: string; readonly participants?: readonly ZapoGroupParticipant[] }) => void
}
export interface ZapoTextBody {
    readonly conversation: string
}
export interface ZapoSendOptions {
    readonly contextInfo?: { readonly mentionedJids: readonly string[] }
    readonly quote?: { readonly id: string; readonly remoteJid: string; readonly participant: string; readonly message: ZapoTextBody }
}
export interface ZapoClient {
    on(event: 'connection', listener: ZapoEvents['connection']): unknown
    on(event: 'auth_qr', listener: ZapoEvents['auth_qr']): unknown
    on(event: 'auth_pairing_required', listener: ZapoEvents['auth_pairing_required']): unknown
    on(event: 'message', listener: ZapoEvents['message']): unknown
    on(event: 'group', listener: ZapoEvents['group']): unknown
    off(event: 'connection', listener: ZapoEvents['connection']): unknown
    off(event: 'auth_qr', listener: ZapoEvents['auth_qr']): unknown
    off(event: 'auth_pairing_required', listener: ZapoEvents['auth_pairing_required']): unknown
    off(event: 'message', listener: ZapoEvents['message']): unknown
    off(event: 'group', listener: ZapoEvents['group']): unknown
    connect(): Promise<void>
    disconnect(): Promise<void>
    getState(): { readonly connected: boolean }
    getCredentials(): { readonly meJid?: string; readonly meLid?: string } | null
    readonly auth: { requestPairingCode(number: string): Promise<string> }
    readonly message: { send(to: string, content: { readonly type: 'text'; readonly text: string }, options?: ZapoSendOptions): Promise<{ readonly id: string; readonly ack?: { readonly error?: number } }> }
    readonly group: { queryGroupMetadata(jid: string): Promise<{ readonly jid: string; readonly subject: string; readonly announce: boolean; readonly participants: readonly ZapoGroupParticipant[] }> }
}
/** User-owned store returned by Zapo createStore(). Session contents stay native. */
export interface ZapoAuthStore {
    session(sessionId: string): unknown
    destroyCaches(): Promise<void>
    destroy(): Promise<void>
}
/** Structural Zapo logger: matches the native SDK's message-first logger API. */
export type ZapoLogLevel = 'trace' | 'debug' | 'info' | 'warn' | 'error'
export interface ZapoLogger {
    readonly level: ZapoLogLevel
    trace(message: string, context?: Readonly<Record<string, unknown>>): void
    debug(message: string, context?: Readonly<Record<string, unknown>>): void
    info(message: string, context?: Readonly<Record<string, unknown>>): void
    warn(message: string, context?: Readonly<Record<string, unknown>>): void
    error(message: string, context?: Readonly<Record<string, unknown>>): void
    child(bindings: Readonly<Record<string, unknown>>, options?: { readonly level?: ZapoLogLevel }): ZapoLogger
}
function noop(): void {}
// Zapo has no silent level; use its highest level and discard every record.
const silentLogger: ZapoLogger = Object.freeze({
    level: 'error', trace: noop, debug: noop, info: noop, warn: noop, error: noop,
    child: () => silentLogger,
})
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
// The SDK remains an optional peer for SDK-free builds and fixture tests.
// Its constructor and the actual WaStore are checked by the native type test.
const nativePackage = 'zapo-js'
type NativeConstructor = new (options: { store: ZapoAuthStore; sessionId: string }, logger: ZapoLogger) => ZapoClient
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
function record(value: unknown): Record<string, unknown> | undefined {
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}
function textBody(value: unknown): { text: string; context?: Record<string, unknown> } | undefined {
    const body = record(value)
    if (!body) return
    // Do not unwrap protected, disappearing or protocol payloads. Zapo's proto
    // decoder may include $unknowns and messageContextInfo alongside content.
    const variants = Object.keys(body).filter(k => k !== 'messageContextInfo' && k !== '$unknowns' && body[k] != null)
    if (variants.length !== 1) return
    if (variants[0] === 'conversation' && typeof body.conversation === 'string') return { text: body.conversation }
    const extended = variants[0] === 'extendedTextMessage' ? record(body.extendedTextMessage) : undefined
    if (extended && typeof extended.text === 'string') return { text: extended.text, context: record(extended.contextInfo) }
}
function participant(p: ZapoGroupParticipant): TransportIdentity | undefined {
    // Group metadata uses PN JIDs in phoneNumber (not bare digits).
    return identity(p.jid, p.lid, p.lidJid, p.phoneNumber, p.phoneJid)
}
interface Observed {
    readonly snapshot: TransportMessageSnapshot
    readonly nativeParticipant: string
}
interface Session {
    readonly ingress: TransportIngress
    readonly remove: (() => void)[]
    readonly observed: Map<string, Observed>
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
    let current: Session | undefined
    function report(error: unknown): void {
        try { options.logger?.error('Zapo adapter ingress failed', { error }) } catch { /* loggers cannot break lifecycle */ }
        try { options.onError?.(error) } catch { /* observers cannot break lifecycle */ }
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
    function quoted(session: Session, source: TransportMessage, context?: Record<string, unknown>): TransportMessageSnapshot | undefined {
        if (!context || !validId(context.stanzaId) || context.stanzaId === source.id || !context.quotedMessage) return
        if (context.remoteJid && (group.test(source.chatId) ? context.remoteJid : canonical(context.remoteJid)) !== source.chatId) return
        const claimed = identity(context.participant)
        const cached = session.observed.get(keyFor(source.chatId, context.stanzaId))
        if (cached) return (!context.participant || (claimed && same(claimed, cached.snapshot.sender))) ? cached.snapshot : undefined
        if (!claimed || session.unsupported.has(keyFor(source.chatId, context.stanzaId))) return
        const content = textBody(context.quotedMessage)
        if (!content || content.context?.expiration) return
        const bot = account(session)
        const fromMe = same(claimed, bot)
        const peer = source.fromMe ? identity(source.chatId) : source.sender
        if (!fromMe && !group.test(source.chatId) && (!peer || !same(peer, claimed))) return
        return { id: context.stanzaId, sender: fromMe ? bot : !group.test(source.chatId) && peer ? peer : claimed, fromMe, text: content.text }
    }
    function receive(session: Session, event: ZapoMessageEvent): void {
        if (!active(session)) return
        const { key } = event
        if (!key || !validId(key.id) || key.isBroadcast || key.isNewsletter || typeof key.fromMe !== 'boolean') return
        const inGroup = group.test(key.remoteJid)
        const chatId = inGroup ? key.remoteJid : canonical(key.remoteJid)
        if (!chatId) return
        const bot = account(session)
        const sender = key.fromMe ? bot : inGroup ? identity(key.participant, key.participantAlt) : identity(key.remoteJid, key.remoteJidAlt)
        if (!sender || (!key.fromMe && same(sender, bot))) return
        const body = record(event.message)
        const reaction = record(body?.reactionMessage)
        if (reaction && Object.keys(body!).filter(k => k !== 'messageContextInfo' && k !== '$unknowns' && body![k] != null).length === 1) {
            const target = record(reaction.key)
            if (validId(target?.id) && typeof reaction.text === 'string' && (!target?.remoteJid || (inGroup ? target.remoteJid : canonical(target.remoteJid)) === chatId)) {
                session.ingress.reaction({ id: key.id, chatId, sender, fromMe: key.fromMe, text: reaction.text, targetId: target.id })
            }
            return
        }
        const content = textBody(body)
        if (!content || event.expirationSeconds || content.context?.expiration) {
            const id = keyFor(chatId, key.id)
            session.observed.delete(id)
            session.unsupported.add(id)
            if (session.unsupported.size > 1024) session.unsupported.delete(session.unsupported.values().next().value!)
            return
        }
        const snapshot: TransportMessageSnapshot = { id: key.id, sender, fromMe: key.fromMe, text: content.text, ...(typeof event.pushName === 'string' ? { pushName: event.pushName } : {}) }
        const mentioned = content.context?.mentionedJid
        const mentions = Array.isArray(mentioned) ? [...new Set(mentioned.map(canonical).filter((id): id is string => !!id))] : undefined
        const source: TransportMessage = { ...snapshot, chatId, ...(mentions?.length ? { mentions } : {}) }
        const original = quoted(session, source, content.context)
        // An embedded quote is never entered into the observed-message cache.
        remember(session, chatId, { snapshot, nativeParticipant: canonical(inGroup ? key.participant : key.fromMe ? bot.id : key.remoteJid) ?? sender.id })
        void session.ingress.receive({ ...source, ...(original ? { quoted: original } : {}) }).catch(report)
    }
    function dispatch(session: Session, event: ZapoMessageEvent): void { try { receive(session, event) } catch (error) { report(error) } }
    async function cleanup(session: Session): Promise<void> {
        if (session.cleanup) return session.cleanup
        session.ready = false; session.dispatching = false; session.accepting = false; session.queue.length = 0; session.observed.clear(); session.unsupported.clear()
        session.reject?.(new TransportError('NOT_READY', 'Zapo startup cancelled'))
        for (const remove of session.remove.splice(0)) remove()
        const task = Promise.resolve().then(() => session.client?.disconnect())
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
    return {
        name: 'zapo',
        get identity() { return account(ready()) },
        async start(ingress) {
            if (current || owners.get(auth)?.has(sessionId)) throw new TransportError('STARTUP_FAILED', 'Zapo auth session is already owned by a transport')
            const session: Session = { ingress, remove: [], observed: new Map(), unsupported: new Set(), queue: [], ready: false, dispatching: false, accepting: true, failed: false }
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
                            const { WaClient } = await import(nativePackage) as { WaClient: NativeConstructor }
                            if (!session.accepting || session.failed) return
                            ownedClient = new WaClient({ store: auth, sessionId }, options.logger ?? silentLogger)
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
                                        session.failed = true; session.ready = false; session.observed.clear(); session.unsupported.clear()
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
                            session.failed = true; session.ready = false; session.observed.clear(); session.unsupported.clear(); session.queue.length = 0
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
                                    const ids = [...new Set((event.participants ?? []).map(participant).filter((p): p is TransportIdentity => !!p).map(p => p.id))]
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
            const { chatId, text, quoteId, mentions } = request
            if (!(group.test(chatId) || canonical(chatId) === chatId) || typeof text !== 'string' || (quoteId !== undefined && !validId(quoteId)) || mentions?.some(id => canonical(id) !== id)) throw new TypeError('Invalid Zapo text delivery')
            const original = quoteId === undefined ? undefined : session.observed.get(keyFor(chatId, quoteId))
            if (quoteId !== undefined && !original) throw new TransportUnsupportedError('quote of an unobserved Zapo message')
            const result = await session.client!.message.send(chatId, { type: 'text', text }, {
                ...(mentions?.length ? { contextInfo: { mentionedJids: mentions } } : {}),
                ...(original ? { quote: { id: original.snapshot.id, remoteJid: chatId, participant: original.nativeParticipant, message: { conversation: original.snapshot.text } } } : {}),
            })
            assertActive(session)
            if (!validId(result.id) || result.ack?.error) throw new Error('Zapo did not acknowledge the message')
            remember(session, chatId, { snapshot: { id: result.id, sender: account(session), text, fromMe: true }, nativeParticipant: account(session).id })
            return { id: result.id }
        },
        async groupMetadata(chatId) {
            const session = ready()
            const data = await session.client!.group.queryGroupMetadata(chatId)
            assertActive(session)
            if (data.jid !== chatId || !group.test(data.jid)) throw new Error('Zapo returned mismatched group metadata')
            const participants: TransportParticipant[] = data.participants.map(p => {
                const id = participant(p)
                if (!id) throw new Error('Invalid Zapo group participant identity')
                return { ...id, role: p.isSuperAdmin ? 'superadmin' : p.isAdmin ? 'admin' : 'member' }
            })
            return { id: data.jid, subject: data.subject, announce: data.announce, participants }
        },
    }
}
