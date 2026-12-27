import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { registerHooks } from 'node:module'
import { setImmediate as tick } from 'node:timers/promises'
import { test } from 'node:test'
import { createTransport } from '@yabaijs/zapo-adapter'
import { inspectTransport, TransportError } from 'yabai/transport'

// Exercise the public factory with an isolated native constructor fixture.
const fakeSdk = 'data:text/javascript,' + encodeURIComponent(`export class WaClient {
    constructor({ store, sessionId }, logger) {
        store.created.push(sessionId)
        store.loggers.push(logger)
        return store.fixtureClient
    }
}`)
registerHooks({ resolve(specifier, context, nextResolve) {
    return nextResolve(specifier === 'zapo-js' ? fakeSdk : specifier, context)
} })
await import(fakeSdk)

class Client extends EventEmitter {
    store = {
        fixtureClient: this, created: [], loggers: [], destroyed: 0,
        session() {}, async destroyCaches() {}, async destroy() { this.destroyed++ },
    }
    credentials = { meJid: '9:2@s.whatsapp.net', meLid: '99@lid' }
    connected = false
    autoOpen = true
    calls = []
    closed = 0
    connects = 0
    auth = { requestPairingCode: async number => { this.calls.push({ pairing: number }); return 'ABCD1234' } }
    message = { send: async (chatId, body, options) => {
        this.calls.push({ chatId, body, options }); return { id: 'sent-' + this.calls.length }
    } }
    group = { queryGroupMetadata: async jid => ({ jid, subject: 'group', announce: false, participants: [
        { jid: '99@lid', phoneNumber: '9@s.whatsapp.net', isAdmin: true, isSuperAdmin: true },
        { jid: '1@s.whatsapp.net', lid: '11@lid', isAdmin: true },
    ] }) }
    getCredentials() { return this.credentials }
    getState() { return { connected: this.connected } }
    open() { this.connected = true; this.emit('connection', { status: 'open', reason: 'connected', isLogout: false }) }
    async connect() { this.connects++; if (this.autoOpen) this.open() }
    async disconnect() { this.closed++; this.connected = false; this.emit('connection', { status: 'close', reason: 'client_disconnected', isLogout: false }) }
}
function fixture(client = new Client(), options = {}) {
    const events = { messages: [], reactions: [], states: [], groups: [], membership: [], errors: [] }
    const ingress = {
        async receive(m) { events.messages.push(m) },
        async receiveBatch(m) { events.messages.push(...m) },
        reaction(r) { events.reactions.push(r) },
        connectionState(s) { events.states.push(s) },
        invalidateGroup(id) { events.groups.push(id) },
        membership(...args) { events.membership.push(args) },
    }
    return { client, events, ingress, adapter: createTransport({ auth: client.store, onError: e => events.errors.push(e), ...options }) }
}
const incoming = (id, message, key = {}, more = {}) => ({ key: { id, remoteJid: '1@s.whatsapp.net', remoteJidAlt: '11@lid', fromMe: false, isBroadcast: false, isNewsletter: false, ...key }, message, ...more })
const reply = (id, participant = '11@lid', extra = {}) => ({ extendedTextMessage: { text: '!inspect', contextInfo: { stanzaId: id, participant, quotedMessage: { conversation: 'embedded' }, ...extra } } })

test('native readiness waits for open after connect; identity is discovered, early messages delivered after start', async () => {
    const client = new Client(); client.autoOpen = false
    const { adapter, events, ingress } = fixture(client)
    assert.throws(() => adapter.identity, { code: 'NOT_READY' })
    let done = false
    const started = adapter.start(ingress).then(() => { done = true })
    await tick(); assert.equal(done, false)
    client.emit('message', incoming('early', { conversation: '!ping' }))
    client.open(); await started
    assert.deepEqual(adapter.identity, { id: '99@lid', phone: '9@s.whatsapp.net' })
    assert.equal(events.messages.length, 0)
    await tick(); assert.equal(events.messages[0].text, '!ping')
    await adapter.stop()
    assert.equal(client.listenerCount('message'), 0)
    assert.equal(client.listenerCount('connection'), 0)
})

test('pairing and QR callbacks, no account configuration', async () => {
    const client = new Client(); client.autoOpen = false
    const codes = [], qrs = []
    const { adapter, ingress } = fixture(client, { pairing: { number: '123', onCode: c => codes.push(c) }, onQr: q => qrs.push(q) })
    const start = adapter.start(ingress)
    await tick(); client.emit('auth_qr', { qr: 'QR', ttlMs: 30 }); client.emit('auth_pairing_required', { forceManual: false }); client.emit('auth_pairing_required', { forceManual: false }); await tick()
    assert.deepEqual(codes, ['ABCD1234']); assert.deepEqual(qrs, []); assert.deepEqual(client.calls, [{ pairing: '123' }])
    client.open(); await start; await adapter.stop()
    const next = fixture(client, { onQr: q => qrs.push(q) }); const starting = next.adapter.start(next.ingress)
    await tick(); client.emit('auth_qr', { qr: 'new QR', ttlMs: 30 }); client.open(); await starting
    assert.deepEqual(qrs, ['new QR']); await next.adapter.stop()
})

test('initial QR alone requests a pairing code; QR rotations do not replace it', async () => {
    const client = new Client(); client.autoOpen = false
    const codes = [], qrs = []
    const { adapter, ingress } = fixture(client, { pairing: { number: '123', onCode: code => codes.push(code) }, onQr: qr => qrs.push(qr) })
    const started = adapter.start(ingress)
    await tick(); assert.equal(client.calls.length, 0)
    client.emit('auth_qr', { qr: 'initial', ttlMs: 30 })
    client.emit('auth_qr', { qr: 'duplicate', ttlMs: 30 })
    await tick()
    assert.deepEqual(codes, ['ABCD1234']); assert.deepEqual(client.calls, [{ pairing: '123' }]); assert.deepEqual(qrs, [])
    client.emit('auth_qr', { qr: 'rotation', ttlMs: 30 }); await tick()
    assert.equal(client.calls.length, 1)
    client.auth.requestPairingCode = async number => { client.calls.push({ pairing: number }); return 'EFGH5678' }
    client.emit('auth_pairing_required', { forceManual: true })
    client.emit('auth_pairing_required', { forceManual: true }); await tick()
    assert.deepEqual(codes, ['ABCD1234', 'EFGH5678']); assert.equal(client.calls.length, 2)
    client.open(); await started; await adapter.stop()
})

test('pairing-required alone is supported and late pairing results after stop are ignored', async () => {
    const client = new Client(); client.autoOpen = false
    const codes = []
    let complete
    client.auth.requestPairingCode = number => { client.calls.push({ pairing: number }); return new Promise(resolve => { complete = resolve }) }
    const { adapter, ingress } = fixture(client, { pairing: { number: '123', onCode: code => codes.push(code) } })
    const started = adapter.start(ingress)
    const rejected = assert.rejects(started, { code: 'NOT_READY' })
    await tick(); client.emit('auth_pairing_required', { forceManual: false }); await tick()
    assert.equal(client.calls.length, 1)
    await adapter.stop(); await rejected
    complete('ABCD1234'); await tick()
    assert.deepEqual(codes, [])
})

test('normalizes private/group identities, mentions, outgoing identity and reactions; skips unsupported content', async () => {
    const { adapter, client, ingress, events } = fixture()
    await adapter.start(ingress); await tick()
    client.emit('message', incoming('one', { extendedTextMessage: { text: '!ping', contextInfo: { mentionedJid: ['2:1@s.whatsapp.net', '2@s.whatsapp.net', 'bad'] } } }, {}, { pushName: 'Alice' }))
    client.emit('message', incoming('group', { conversation: 'group' }, { remoteJid: '123@g.us', participant: '11:3@lid', participantAlt: '1@s.whatsapp.net' }))
    client.emit('message', incoming('own', { conversation: 'own' }, { fromMe: true }))
    client.emit('message', incoming('protected', { viewOnceMessage: { message: { conversation: 'secret' } } }))
    client.emit('message', incoming('conflict', { conversation: 'bad' }, { remoteJidAlt: '2@s.whatsapp.net' }))
    client.emit('message', incoming('reaction', { reactionMessage: { key: { id: 'one', remoteJid: '1@s.whatsapp.net' }, text: '👍' } }))
    assert.equal(events.messages.length, 3)
    assert.deepEqual(events.messages[0].sender, { id: '11@lid', phone: '1@s.whatsapp.net' })
    assert.deepEqual(events.messages[0].mentions, ['2@s.whatsapp.net']); assert.equal(events.messages[0].pushName, 'Alice')
    assert.equal(events.messages[1].chatId, '123@g.us'); assert.deepEqual(events.messages[1].sender, events.messages[0].sender)
    assert.deepEqual(events.messages[2].sender, adapter.identity); assert.equal(events.reactions[0].targetId, 'one')
    await adapter.stop()
})

test('observed quote wins; uncached text fallback validates chat and is never a send target', async () => {
    const { adapter, client, ingress, events } = fixture()
    await adapter.start(ingress); await tick()
    client.emit('message', incoming('original', { conversation: 'observed' }))
    client.emit('message', incoming('reply1', reply('original')))
    client.emit('message', incoming('reply2', reply('unknown')))
    client.emit('message', incoming('reply3', reply('other', '12@lid')))
    client.emit('message', incoming('reply4', reply('other', '11@lid', { remoteJid: '22@lid' })))
    client.emit('message', incoming('media', { imageMessage: { caption: 'x' } }))
    client.emit('message', incoming('reply5', reply('media')))
    assert.equal(events.messages[1].quoted.text, 'observed'); assert.equal(events.messages[2].quoted.text, 'embedded')
    assert.equal(events.messages[3].quoted, undefined); assert.equal(events.messages[4].quoted, undefined); assert.equal(events.messages[5].quoted, undefined)
    const receipt = await adapter.sendText({ chatId: '1@s.whatsapp.net', quoteId: 'original', mentions: ['2@lid'], text: 'pong' })
    assert.equal(receipt.id, 'sent-1')
    assert.deepEqual(client.calls[0], { chatId: '1@s.whatsapp.net', body: { type: 'text', text: 'pong' }, options: { contextInfo: { mentionedJids: ['2@lid'] }, quote: { id: 'original', remoteJid: '1@s.whatsapp.net', participant: '1@s.whatsapp.net', message: { conversation: 'observed' } } } })
    await assert.rejects(adapter.sendText({ chatId: '1@s.whatsapp.net', quoteId: 'unknown', text: 'no' }), /unobserved/)
    await adapter.stop()
})

test('group metadata and membership invalidate cache; advertises only implemented operations', async () => {
    const { adapter, client, ingress, events } = fixture()
    assert.deepEqual(inspectTransport(adapter).capabilities, ['text', 'groupMetadata'])
    await adapter.start(ingress); await tick()
    const data = await adapter.groupMetadata('123@g.us')
    assert.deepEqual(data.participants, [{ id: '99@lid', phone: '9@s.whatsapp.net', role: 'superadmin' }, { id: '11@lid', phone: '1@s.whatsapp.net', role: 'admin' }])
    client.emit('group', { groupJid: '123@g.us', action: 'add', participants: [{ jid: '1@s.whatsapp.net', lidJid: '11@lid' }] })
    assert.deepEqual(events.groups, ['123@g.us']); assert.deepEqual(events.membership, [['123@g.us', 'add', ['11@lid']]])
    await adapter.stop()
})

test('terminal close rejects stale sends, clears cache and supports explicit stop/start', async () => {
    const { adapter, client, ingress, events } = fixture()
    await adapter.start(ingress); await tick()
    client.emit('message', incoming('original', { conversation: 'cached' }))
    let complete
    client.message.send = () => new Promise(resolve => { complete = resolve })
    const send = adapter.sendText({ chatId: '1@s.whatsapp.net', text: 'pending' })
    client.emit('connection', { status: 'close', reason: 'comms_stopped', isLogout: false }); complete({ id: 'late' })
    await assert.rejects(send, { code: 'NOT_READY' }); assert.deepEqual(events.states, [{ state: 'failed', code: 'CONNECTION_LOST' }])
    await adapter.stop(); await adapter.start(ingress); await tick()
    await assert.rejects(adapter.sendText({ chatId: '1@s.whatsapp.net', quoteId: 'original', text: 'no' }), /unobserved/)
    await adapter.stop()
})

test('startup timeout, invalid account, explicit cancellation and duplicate ownership clean up', async () => {
    const client = new Client(); client.autoOpen = false
    const { adapter, ingress } = fixture(client, { startupTimeout: 20 })
    await assert.rejects(adapter.start(ingress), { code: 'STARTUP_TIMEOUT' }); assert.equal(client.closed, 1); assert.equal(client.listenerCount('message'), 0)
    client.autoOpen = true; client.credentials = null
    await assert.rejects(adapter.start(ingress), { code: 'AUTHENTICATION' }); assert.equal(client.closed, 2)
    client.autoOpen = false; client.credentials = { meJid: '9@s.whatsapp.net' }
    const starting = adapter.start(ingress); const other = fixture(client)
    await assert.rejects(other.adapter.start(other.ingress), { code: 'STARTUP_FAILED' })
    const rejection = assert.rejects(starting, e => e instanceof TransportError && e.code === 'NOT_READY')
    await adapter.stop(); await rejection; assert.equal(client.closed, 3); assert.equal(client.listenerCount('connection'), 0)
})

test('unexpected changed account and logout are terminal failures', async () => {
    const { adapter, client, ingress, events } = fixture()
    await adapter.start(ingress); await tick(); client.credentials = { meJid: '10@s.whatsapp.net' }; client.open()
    assert.deepEqual(events.states, [{ state: 'failed', code: 'ACCOUNT_CHANGED' }]); await adapter.stop()
    await adapter.start(ingress); await tick(); client.emit('connection', { status: 'close', reason: 'stream_error_force_logout', isLogout: true })
    assert.deepEqual(events.states[1], { state: 'failed', code: 'AUTHENTICATION' }); await adapter.stop()
})


test('adapter constructs the native client lazily, preserves the caller store, and reuses its session', async () => {
    const { client, adapter, ingress } = fixture(new Client(), { sessionId: 'custom-session' })
    assert.deepEqual(client.store.created, [])
    await adapter.start(ingress)
    assert.deepEqual(client.store.created, ['custom-session'])
    await adapter.stop()
    await adapter.start(ingress)
    await adapter.stop()
    assert.deepEqual(client.store.created, ['custom-session'])
    assert.equal(client.connects, 2)
    assert.equal(client.closed, 2)
    assert.equal(client.store.destroyed, 0)
})

test('stop immediately during lazy SDK load releases the caller session without constructing a client', async () => {
    const { client, adapter, ingress } = fixture()
    const start = adapter.start(ingress)
    const rejected = assert.rejects(start, { code: 'NOT_READY' })
    await adapter.stop(); await rejected; await tick()
    assert.deepEqual(client.store.created, [])
    await adapter.start(ingress); await adapter.stop()
    assert.deepEqual(client.store.created, ['yabai'])
})


test('Zapo native logger is silent by default and explicit loggers are passed unchanged', async t => {
    const quiet = fixture()
    const spies = ['debug', 'info', 'warn', 'error', 'log'].map(method => t.mock.method(console, method, () => {}))
    await quiet.adapter.start(quiet.ingress)
    try {
        const logger = quiet.client.store.loggers[0]
        assert.equal(logger.level, 'error')
        for (const level of ['trace', 'debug', 'info', 'warn', 'error']) {
            logger[level]('fixture')
            logger.child({ scope: 'test' }, { level: 'trace' })[level]('fixture')
        }
        for (const spy of spies) assert.equal(spy.mock.callCount(), 0)
    } finally { await quiet.adapter.stop() }
    const calls = []
    const logger = { level: 'info', child() { return this }, trace() {}, debug() {}, info() {}, warn() {}, error(...args) { calls.push(args) } }
    const custom = fixture(new Client(), { logger })
    await custom.adapter.start(custom.ingress)
    try { assert.equal(custom.client.store.loggers[0], logger) } finally { await custom.adapter.stop() }
})
