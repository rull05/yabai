import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { registerHooks } from 'node:module'
import { setImmediate as tick } from 'node:timers/promises'
import { test } from 'node:test'
import { createTransport } from '@yabaijs/zapo-adapter'
import { inspectTransport, TransportError } from 'yabai/transport'

// Exercise the public factory with an isolated native constructor fixture.
const fakeSdk = 'data:text/javascript,' + encodeURIComponent(`export { createNoopLogger, getContentType, unwrapMessage } from ${JSON.stringify(import.meta.resolve('zapo-js'))}; export class WaClient {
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
    assert.equal(events.messages[3].quoted, undefined); assert.equal(events.messages[4].quoted, undefined); assert.equal(events.messages[6].quoted.text, 'x'); assert.equal(events.messages[6].quoted.media.kind, 'image')
    const receipt = await adapter.sendText({ chatId: '1@s.whatsapp.net', quoteId: 'original', mentions: ['2@lid'], text: 'pong' })
    assert.equal(receipt.id, 'sent-1')
    assert.deepEqual(client.calls[0], { chatId: '1@s.whatsapp.net', body: { type: 'text', text: 'pong' }, options: { contextInfo: { mentionedJids: ['2@lid'] }, quote: { id: 'original', remoteJid: '1@s.whatsapp.net', participant: '1@s.whatsapp.net', message: { conversation: 'observed' } } } })
    await assert.rejects(adapter.sendText({ chatId: '1@s.whatsapp.net', quoteId: 'unknown', text: 'no' }), /unobserved/)
    await adapter.stop()
})

test('group metadata and membership invalidate cache; advertises only implemented operations', async () => {
    const { adapter, client, ingress, events } = fixture()
    assert.deepEqual(new Set(inspectTransport(adapter).capabilities), new Set(['text', 'mediaSend', 'mediaDownload', 'groupMetadata', 'interactiveSend', 'messageMutation', 'forward', 'groupParticipants', 'groupSettings', 'groupInvite']))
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

test('group text with sender-key sidecars and native sender aliases reaches ingress', async () => {
    const { adapter, client, ingress, events } = fixture()
    await adapter.start(ingress); await tick()
    try {
        const key = { remoteJid: '123@g.us', participant: '11@lid', participantAlt: undefined, remoteJidAlt: undefined }
        const rawNode = { attrs: { participant: '11:3@lid', sender_pn: '1@s.whatsapp.net' } }
        const distribution = { groupId: '123@g.us', axolotlSenderKeyDistributionMessage: new Uint8Array([1]) }
        client.emit('message', incoming('sidecar', { conversation: '!ping', senderKeyDistributionMessage: distribution, $$unknownFieldCount: 1 }, key, { rawNode }))
        client.emit('message', incoming('fast', { extendedTextMessage: { text: '!ping' }, fastRatchetKeySenderKeyDistributionMessage: distribution }, key, { rawNode }))
        client.emit('message', incoming('control', { senderKeyDistributionMessage: distribution }, key, { rawNode }))
        client.emit('message', incoming('mixed', { conversation: '!ping', protocolMessage: {}, senderKeyDistributionMessage: distribution }, key, { rawNode }))
        client.emit('message', incoming('conflict', { conversation: '!ping' }, { ...key, participantAlt: '2@s.whatsapp.net' }, { rawNode }))
        client.emit('message', incoming('protected', { viewOnceMessage: { message: { conversation: '!ping' } }, senderKeyDistributionMessage: distribution }, key, { rawNode }))
        assert.deepEqual(events.messages.map(m => m.id), ['sidecar', 'fast'])
        assert.deepEqual(events.messages[0].sender, { id: '11@lid', phone: '1@s.whatsapp.net' })
    } finally { await adapter.stop() }
})

test('compiled Prism group command inherits owner guard and replies through Zapo', async () => {
    const { Yabai } = await import('yabai')
    const client = new Client()
    // The metadata may carry only one of the sender aliases.
    client.group.queryGroupMetadata = async jid => ({ jid, subject: 'group', announce: false, participants: [
        { jid: '99@lid', phoneNumber: '9@s.whatsapp.net', isAdmin: true },
        { jid: '1@s.whatsapp.net' },
        { jid: '2@s.whatsapp.net' },
    ] })
    const reasons = []
    const logger = { level: 'debug', child() { return this }, trace() {}, debug(message, ctx) { reasons.push([message, ctx]) }, info() {}, warn() {}, error() {} }
    const transport = createTransport({ auth: client.store, logger })
    const ping = new Yabai().command('ping', c => c.action('Pong!'))
    const app = new Yabai({ transport }).withOptions({ prefix: '!' })
        .extend(seed => seed.guard(({ sender }) => sender.jid === '1@s.whatsapp.net'))
        .use(ping).compile().prism()
    await app.run(); await tick()
    try {
        const groupKey = { remoteJid: '123@g.us', participantAlt: undefined, remoteJidAlt: undefined }
        client.emit('message', incoming('owner', { imageMessage: { caption: '!ping', mimetype: 'image/jpeg' }, senderKeyDistributionMessage: {} }, { ...groupKey, participant: '11@lid' }, { expirationSeconds: 86400, rawNode: { attrs: { sender_pn: '1@s.whatsapp.net' } } }))
        client.emit('message', incoming('other', { conversation: '!ping' }, { ...groupKey, participant: '2@s.whatsapp.net' }))
        client.emit('message', incoming('invalid', { conversation: '!ping' }, { ...groupKey, participant: '2@s.whatsapp.net' }, { rawNode: { attrs: { sender_pn: '1@s.whatsapp.net' } } }))
        for (let i = 0; i < 10; i++) await tick()
        assert.equal(client.calls.length, 1)
        assert.equal(client.calls[0].chatId, '123@g.us')
        assert.deepEqual(client.calls[0].body, { type: 'text', text: 'Pong!' })
        assert.equal(client.calls[0].options.quote.id, 'owner')
        assert.equal(client.calls[0].options.quote.message.imageMessage.caption, '!ping')
        assert.ok(reasons.some(([_, ctx]) => ctx.reason === 'invalid or conflicting sender identity' && ctx.inGroup))
        assert.ok(reasons.some(([_, ctx]) => ctx.reason === 'text accepted for dispatch' && ctx.inGroup))
    } finally { await app.stop() }
})

test('failed listener removal does not skip disconnect and can be retried', async () => {
    const { adapter, client, ingress } = fixture()
    await adapter.start(ingress)
    const off = client.off
    client.off = function (name, listener) {
        if (name === 'auth_qr') throw new Error('cannot remove QR listener')
        return off.call(this, name, listener)
    }
    await assert.rejects(adapter.stop(), /cannot remove QR listener/)
    assert.deepEqual(client.eventNames(), ['auth_qr'])
    assert.equal(client.closed, 1)
    await assert.rejects(adapter.start(ingress), /already owned/)
    client.off = off
    await adapter.stop()
    assert.equal(client.closed, 1)
    assert.deepEqual(client.eventNames(), [])
    await adapter.start(ingress)
    await adapter.stop()
})

test('ephemeral envelopes preserve text and mentions without accepting expired or view-once content', async () => {
    const { adapter, client, ingress, events } = fixture()
    await adapter.start(ingress); await tick()
    const wrap = message => ({ ephemeralMessage: { message } })
    try {
        const text = wrap({ extendedTextMessage: { text: '!ping', contextInfo: { expiration: 60, mentionedJid: ['11@lid'] } } })
        client.emit('message', incoming('active', text))
        client.emit('message', incoming('expired', text, {}, { timestampSeconds: 1 }))
        client.emit('message', incoming('protected', wrap({ viewOnceMessage: { message: { conversation: '!ping' } } })))
        assert.deepEqual(events.messages.map(m => [m.id, m.text, m.mentions]), [['active', '!ping', ['11@lid']]])
        await assert.rejects(adapter.sendText({ chatId: '1@s.whatsapp.net', text: 'late', quoteId: 'expired' }))
    } finally { await adapter.stop() }
})

test('captioned media keeps metadata and mentions, but never dispatches protected captions', async () => {
    const { adapter, client, ingress, events } = fixture()
    await adapter.start(ingress); await tick()
    try {
        const documentMessage = { caption: '!file', fileName: 'notes.pdf', mimetype: 'application/pdf' }
        client.emit('message', incoming('doc', { documentWithCaptionMessage: { message: { documentMessage } } }))
        client.emit('message', incoming('video', { videoMessage: { caption: '!watch', contextInfo: { mentionedJid: ['11@lid'] } } }))
        client.emit('message', incoming('private', { imageMessage: { caption: '!hidden', viewOnce: true } }))
        client.emit('message', incoming('empty', { imageMessage: {} }))
        assert.deepEqual(events.messages.map(m => [m.text, m.media.kind]), [['!file', 'document'], ['!watch', 'video'], ['', 'image']])
        assert.equal(events.messages[0].media.fileName, 'notes.pdf')
        assert.deepEqual(events.messages[1].mentions, ['11@lid'])
    } finally { await adapter.stop() }
})

test('downloads received and embedded attachments only on request, and sends through the SDK', async () => {
    const { Readable } = await import('node:stream')
    const { adapter, client, ingress, events } = fixture()
    const bytes = Buffer.from('fixture')
    const downloads = []
    client.message.downloadBytes = async raw => { downloads.push(raw); return bytes }
    client.message.download = async raw => { downloads.push(raw); return Readable.from([bytes]) }
    await adapter.start(ingress); await tick()
    try {
        const audio = { audioMessage: { mimetype: 'audio/ogg' } }
        const sticker = { stickerMessage: { mimetype: 'image/webp' } }
        client.emit('message', incoming('voice', audio))
        client.emit('message', incoming('reply', reply('embedded', '11@lid', { quotedMessage: sticker })))
        const [voice, response] = events.messages
        assert.equal(downloads.length, 0)
        const target = { chatId: voice.chatId, messageId: voice.id, media: voice.media, mode: 'buffer' }
        assert.deepEqual(await adapter.downloadMedia(target), bytes)
        await assert.rejects(adapter.downloadMedia({ ...target, chatId: '2@lid' }))
        const stream = await adapter.downloadMedia({ ...target, messageId: 'embedded', media: response.quoted.media, mode: 'stream' })
        assert.deepEqual(await stream.toArray(), [bytes])
        assert.deepEqual(downloads, [audio, sticker])
        const receipt = await adapter.sendMedia({ chatId: voice.chatId, source: bytes, kind: 'document', fileName: 'demo.txt', caption: 'demo', quoteId: voice.id })
        assert.ok(receipt.id)
        assert.deepEqual(client.calls[0].body, { type: 'document', media: bytes, mimetype: 'application/octet-stream', fileName: 'demo.txt', caption: 'demo' })
        assert.deepEqual(client.calls[0].options.quote.message, audio)
    } finally { await adapter.stop() }
})

test('normalization matches Baileys button/list selection semantics, with mentions and native reply payload', async () => {
    const { adapter, client, ingress, events } = fixture()
    await adapter.start(ingress); await tick()
    try {
        const button = { buttonsResponseMessage: { selectedButtonId: '!ping', selectedDisplayText: 'Ping', contextInfo: { mentionedJid: ['11@lid'] } } }
        const list = { listResponseMessage: { title: 'Profile', singleSelectReply: { selectedRowId: '!profile' } } }
        client.emit('message', incoming('button', button))
        client.emit('message', incoming('list', list))
        client.emit('message', incoming('invalid', { buttonsResponseMessage: { selectedDisplayText: '!ping' } }))
        client.emit('message', incoming('quote', reply('button')))
        client.emit('message', incoming('fallback', reply('not-seen', '11@lid', { quotedMessage: list })))
        assert.deepEqual(events.messages.map(m => [m.id, m.text, m.selection]), [
            ['button', '!ping', { kind: 'button', id: '!ping' }],
            ['list', '!profile', { kind: 'list', id: '!profile' }],
            ['quote', '!inspect', undefined], ['fallback', '!inspect', undefined],
        ])
        assert.deepEqual(events.messages[0].mentions, ['11@lid'])
        assert.deepEqual(events.messages[2].quoted.selection, { kind: 'button', id: '!ping' })
        assert.deepEqual(events.messages[3].quoted.selection, { kind: 'list', id: '!profile' })
        await adapter.sendText({ chatId: '1@s.whatsapp.net', quoteId: 'button', text: 'pong' })
        assert.deepEqual(client.calls[0].options.quote.message, button)
    } finally { await adapter.stop() }
})

test('nested ordinary wrappers preserve group text, context, media and reaction semantics', async () => {
    const { adapter, client, ingress, events } = fixture()
    await adapter.start(ingress); await tick()
    const key = { remoteJid: '123@g.us', participant: '11@lid', participantAlt: '1@s.whatsapp.net', remoteJidAlt: undefined }
    const wrap = (name, message) => ({ [name]: { message }, senderKeyDistributionMessage: {} })
    try {
        const original = { extendedTextMessage: { text: '!ping', contextInfo: { mentionedJid: ['11@lid'], expiration: 60 } } }
        client.emit('message', incoming('nested', wrap('ephemeralMessage', wrap('groupMentionedMessage', original)), key))
        client.emit('message', incoming('caption', wrap('groupMentionedMessage', { imageMessage: { caption: '!image', mimetype: 'image/jpeg' } }), key))
        client.emit('message', incoming('forward', wrap('botForwardedMessage', { conversation: '!forward' }), key))
        client.emit('message', incoming('quote', wrap('groupMentionedMessage', { extendedTextMessage: { text: '!inspect', contextInfo: { stanzaId: 'nested', participant: '11@lid', quotedMessage: { conversation: 'untrusted' } } } }), key))
        client.emit('message', incoming('reaction', wrap('groupMentionedMessage', { reactionMessage: { key: { id: 'nested', remoteJid: '123@g.us' }, text: '👍' } }), key))
        assert.deepEqual(events.messages.map(m => [m.id, m.text]), [['nested', '!ping'], ['caption', '!image'], ['forward', '!forward'], ['quote', '!inspect']])
        assert.deepEqual(events.messages[0].mentions, ['11@lid'])
        assert.equal(events.messages[1].media.kind, 'image')
        assert.equal(events.messages[3].quoted.text, '!ping')
        assert.equal(events.reactions[0].targetId, 'nested')
    } finally { await adapter.stop() }
})

test('device echoes require self-authorship and matching destination; unsafe and ambiguous wrappers stay rejected', async () => {
    const reasons = []
    const logger = { level: 'debug', child() { return this }, trace() {}, debug(_, ctx) { reasons.push(ctx) }, info() {}, warn() {}, error() {} }
    const { adapter, client, ingress, events } = fixture(new Client(), { logger })
    await adapter.start(ingress); await tick()
    const wrap = (name, message) => ({ [name]: { message } })
    const plain = { conversation: '!ping' }
    try {
        const device = destinationJid => ({ deviceSentMessage: { destinationJid, message: plain } })
        client.emit('message', incoming('self', device('11@lid'), { fromMe: true }))
        client.emit('message', incoming('other', device('11@lid')))
        client.emit('message', incoming('wrong-chat', device('2@lid'), { fromMe: true }))
        client.emit('message', incoming('wrong-destination', device('invalid'), { fromMe: true, remoteJidAlt: undefined }))
        client.emit('message', incoming('protected', wrap('groupMentionedMessage', wrap('viewOnceMessageV2', plain))))
        client.emit('message', incoming('edit', wrap('groupMentionedMessage', wrap('editedMessage', plain))))
        client.emit('message', incoming('mixed', wrap('groupMentionedMessage', { ...plain, protocolMessage: {} })))
        client.emit('message', incoming('status', wrap('groupStatusMessage', plain)))
        let deep = plain
        for (let i = 0; i < 10; i++) deep = wrap('groupMentionedMessage', deep)
        client.emit('message', incoming('deep', deep))
        assert.deepEqual(events.messages.map(m => m.id), ['self'])
        assert.ok(reasons.some(r => r.reason === 'unsupported message content' && r.wrappers?.includes('groupMentionedMessage') && r.contentTypes?.includes('viewOnceMessageV2')))
        assert.ok(reasons.some(r => r.contentTypes?.includes('conversation') && r.contentTypes?.includes('protocolMessage')))
        assert.ok(!JSON.stringify(reasons).includes('!ping'))
    } finally { await adapter.stop() }
})


test('audio and lottie sticker envelopes normalize as stickers, preserving native download and quote payloads', async () => {
    const { adapter, client, ingress, events } = fixture()
    const bytes = Buffer.from('sticker')
    const downloads = []
    client.message.downloadBytes = async raw => { downloads.push(raw); return bytes }
    await adapter.start(ingress); await tick()
    try {
        const audio = { audioStickerMessage: { message: { stickerMessage: { mimetype: 'image/webp', audioMessage: {} } } } }
        const lottie = { lottieStickerMessage: { message: { stickerMessage: { isLottie: true } } } }
        const key = { remoteJid: '123@g.us', participant: '11@lid', participantAlt: '1@s.whatsapp.net', remoteJidAlt: undefined }
        client.emit('message', incoming('audio-sticker', audio, key))
        client.emit('message', incoming('lottie-sticker', { ephemeralMessage: { message: lottie } }, key))
        client.emit('message', incoming('bad-sticker', { audioStickerMessage: { message: { conversation: '!ping' } } }, key))
        client.emit('message', incoming('mixed-sticker', { audioStickerMessage: { message: { stickerMessage: {}, protocolMessage: {} } } }, key))
        client.emit('message', incoming('protected-sticker', { audioStickerMessage: { message: { viewOnceMessage: { message: audio } } } }, key))
        assert.deepEqual(events.messages.map(m => [m.id, m.text, m.media.kind]), [['audio-sticker', '', 'sticker'], ['lottie-sticker', '', 'sticker']])
        const first = events.messages[0]
        assert.deepEqual(await adapter.downloadMedia({ chatId: first.chatId, messageId: first.id, media: first.media, mode: 'buffer' }), bytes)
        assert.deepEqual(downloads, [audio])
        await adapter.sendText({ chatId: first.chatId, quoteId: first.id, text: 'ok' })
        assert.deepEqual(client.calls[0].options.quote.message, audio)
    } finally { await adapter.stop() }
})

test('native normalization covers every supported content family through ordinary envelope combinations', async () => {
    const { adapter, client, ingress, events } = fixture()
    await adapter.start(ingress); await tick()
    const cases = [
        [{ conversation: 'plain' }, 'plain'],
        [{ extendedTextMessage: { text: 'extended' } }, 'extended'],
        [{ buttonsResponseMessage: { selectedButtonId: 'button' } }, 'button', undefined, 'button'],
        [{ listResponseMessage: { singleSelectReply: { selectedRowId: 'row' } } }, 'row', undefined, 'list'],
        [{ templateButtonReplyMessage: { selectedId: 'template' } }, 'template', undefined, 'button'],
        [{ imageMessage: { caption: 'photo' } }, 'photo', 'image'],
        [{ videoMessage: { caption: 'video' } }, 'video', 'video'],
        [{ ptvMessage: {} }, '', 'video'],
        [{ audioMessage: {} }, '', 'audio'],
        [{ stickerMessage: {} }, '', 'sticker'],
        [{ documentMessage: { caption: 'file' } }, 'file', 'document'],
        [{ documentWithCaptionMessage: { message: { documentMessage: { caption: 'wrapped file' } } } }, 'wrapped file', 'document'],
        [{ audioStickerMessage: { message: { stickerMessage: {} } } }, '', 'sticker'],
        [{ lottieStickerMessage: { message: { stickerMessage: {} } } }, '', 'sticker'],
    ]
    const wrappers = [[], ['ephemeralMessage'], ['groupMentionedMessage'], ['botForwardedMessage'], ['ephemeralMessage', 'groupMentionedMessage', 'botForwardedMessage']]
    const key = { remoteJid: '123@g.us', participant: '11@lid', participantAlt: '1@s.whatsapp.net', remoteJidAlt: undefined }
    const expected = []
    try {
        for (const [n, [payload, text, kind, selection]] of cases.entries()) {
            for (const [w, chain] of wrappers.entries()) {
                const id = `family-${n}-${w}`
                const body = chain.reduceRight((message, name) => ({ [name]: { message }, senderKeyDistributionMessage: {} }), { ...payload, messageContextInfo: {}, fastRatchetKeySenderKeyDistributionMessage: {}, $unknowns: [] })
                client.emit('message', incoming(id, body, key))
                expected.push([id, text, kind, selection])
            }
        }
        assert.deepEqual(events.messages.map(m => [m.id, m.text, m.media?.kind, m.selection?.kind]), expected)
        const video = events.messages.find(m => m.id === 'family-7-4')
        const downloads = []
        client.message.downloadBytes = async body => { downloads.push(body); return Buffer.from('ptv') }
        assert.deepEqual(await adapter.downloadMedia({ chatId: video.chatId, messageId: video.id, media: video.media, mode: 'buffer' }), Buffer.from('ptv'))
        assert.deepEqual(downloads, [{ ptvMessage: {} }])
        await adapter.sendText({ chatId: video.chatId, quoteId: video.id, text: 'reply' })
        assert.deepEqual(client.calls[0].options.quote.message, { ptvMessage: {} })
    } finally { await adapter.stop() }
})

test('native unwrapping cannot promote protected, control, ambiguous or cyclic content into a command', async () => {
    const { adapter, client, ingress, events } = fixture()
    await adapter.start(ingress); await tick()
    try {
        const plain = { conversation: '!ping' }
        const wrap = (field, message) => ({ [field]: { message } })
        const blocked = ['viewOnceMessage', 'viewOnceMessageV2', 'viewOnceMessageV2Extension', 'editedMessage', 'botInvokeMessage', 'groupStatusMessage', 'groupStatusMessageV2', 'associatedChildMessage', 'limitSharingMessage', 'spoilerMessage']
        for (const field of blocked) client.emit('message', incoming(field, wrap('groupMentionedMessage', wrap(field, plain))))
        client.emit('message', incoming('protected-ptv', { ptvMessage: { viewOnce: true } }))
        client.emit('message', incoming('mixed', { ...plain, protocolMessage: {} }))
        client.emit('message', incoming('bad-doc', wrap('documentWithCaptionMessage', plain)))
        client.emit('message', incoming('bad-sticker', wrap('audioStickerMessage', wrap('groupMentionedMessage', plain))))
        client.emit('message', incoming('control', { protocolMessage: {} }))
        const cycle = { groupMentionedMessage: {} }; cycle.groupMentionedMessage.message = cycle
        client.emit('message', incoming('cycle', cycle))
        assert.deepEqual(events.messages, [])
    } finally { await adapter.stop() }
})


test('mutations translate all five operations using observed native group targets', async () => {
    const { adapter, client, ingress } = fixture()
    await adapter.start(ingress); await tick()
    try {
        const chatId = '123@g.us'
        client.emit('message', incoming('peer', { conversation: 'hello' }, { remoteJid: chatId, participant: '1:3@s.whatsapp.net', participantAlt: '11@lid' }))
        const peer = { chatId, messageId: 'peer', fromMe: false, participantId: '11@lid' }
        const key = { remoteJid: chatId, id: 'peer', fromMe: false, participant: '1@s.whatsapp.net' }
        await adapter.mutateMessage({ ...peer, kind: 'reaction', text: '👍' })
        await adapter.mutateMessage({ ...peer, kind: 'reaction', text: '' })
        await adapter.mutateMessage({ ...peer, kind: 'pin', duration: 604800 })
        await adapter.mutateMessage({ ...peer, kind: 'unpin' })
        assert.deepEqual(client.calls.map(c => c.body), [
            { type: 'reaction', target: key, emoji: '👍' }, { type: 'reaction', target: key, emoji: '' },
            { type: 'pin', target: key, durationSecs: 604800 }, { type: 'unpin', target: key },
        ])
        await assert.rejects(adapter.mutateMessage({ ...peer, kind: 'edit', text: 'no' }), /another sender/)
        await assert.rejects(adapter.mutateMessage({ ...peer, participantId: '12@lid', kind: 'delete' }), /sender/)
        await assert.rejects(adapter.mutateMessage({ ...peer, fromMe: true, kind: 'delete' }), /sender/)
        await assert.rejects(adapter.mutateMessage({ ...peer, chatId: '456@g.us', kind: 'delete' }), /unknown/)
        await assert.rejects(adapter.mutateMessage({ ...peer, kind: 'pin', duration: 42 }), /duration/)
        assert.equal(client.calls.length, 4)
        const sent = await adapter.sendText({ chatId, text: 'Pong!' })
        const own = { chatId, messageId: sent.id, fromMe: true, participantId: '99@lid' }
        await adapter.mutateMessage({ ...own, kind: 'edit', text: 'Pong! 10ms', mentions: ['11@lid'] })
        assert.deepEqual(client.calls.at(-1), { chatId, body: { type: 'text', text: 'Pong! 10ms' }, options: {
            contextInfo: { mentionedJids: ['11@lid'] }, editKey: { remoteJid: chatId, id: sent.id, fromMe: true, participant: '99@lid' },
        } })
        await adapter.sendText({ chatId, quoteId: sent.id, text: 'quoted' })
        assert.equal(client.calls.at(-1).options.quote.message.conversation, 'Pong! 10ms')
        await adapter.mutateMessage({ ...peer, kind: 'delete' })
        assert.deepEqual(client.calls.at(-1).body, { type: 'revoke', target: key })
        await assert.rejects(adapter.mutateMessage({ ...peer, kind: 'reaction', text: 'x' }), /unknown/)
    } finally { await adapter.stop() }
})

test('mutation rejects embedded and expired originals and does not update cache on native failure', async () => {
    const { adapter, client, ingress } = fixture()
    await adapter.start(ingress); await tick()
    try {
        const chatId = '1@s.whatsapp.net'
        const peer = { chatId, fromMe: false, kind: 'delete' }
        client.emit('message', incoming('reply', reply('embedded')))
        client.emit('message', incoming('expired', { conversation: 'old' }, {}, { expirationSeconds: 1, timestampSeconds: 1 }))
        for (const messageId of ['embedded', 'expired']) await assert.rejects(adapter.mutateMessage({ ...peer, messageId }), /unknown/)
        const sent = await adapter.sendText({ chatId, text: 'before' })
        const send = client.message.send
        client.message.send = async () => ({ id: 'failed', ack: { error: '403' } })
        await assert.rejects(adapter.mutateMessage({ chatId, messageId: sent.id, fromMe: true, kind: 'edit', text: 'after' }), /acknowledge/)
        client.message.send = send
        await adapter.sendText({ chatId, quoteId: sent.id, text: 'quote' })
        assert.equal(client.calls.at(-1).options.quote.message.conversation, 'before')
        const media = await adapter.sendMedia({ chatId, source: Buffer.from('demo'), kind: 'image' })
        await assert.rejects(adapter.sendText({ chatId, quoteId: media.id, text: 'quote' }), /unobserved/)
        await assert.rejects(adapter.mutateMessage({ chatId, messageId: media.id, fromMe: true, kind: 'edit', text: 'no' }), /non-text/)
        await adapter.mutateMessage({ chatId, messageId: media.id, fromMe: true, kind: 'reaction', text: '👍' })
        assert.deepEqual(client.calls.at(-1).body.target, { remoteJid: chatId, id: media.id, fromMe: true })
        let finish
        client.message.send = () => new Promise(resolve => { finish = resolve })
        const pending = adapter.mutateMessage({ chatId, messageId: sent.id, fromMe: true, kind: 'delete' })
        const rejected = assert.rejects(pending, { code: 'NOT_READY' })
        await adapter.stop(); finish({ id: 'late' }); await rejected
    } finally { await adapter.stop() }
})


test('forwarding preserves native media, captions, mentions and score without source chat context', async () => {
    const { adapter, client, ingress } = fixture()
    await adapter.start(ingress); await tick()
    try {
        const chatId = '123@g.us', destination = '2@s.whatsapp.net'
        const key = { remoteJid: chatId, participant: '11@lid', participantAlt: '1@s.whatsapp.net' }
        const contextInfo = { stanzaId: 'quoted', participant: '11@lid', quotedMessage: { conversation: 'private quote' }, forwardingScore: 3, mentionedJid: ['11@lid'] }
        const request = messageId => ({ chatId: destination, source: { chatId, messageId, fromMe: false, participantId: '11@lid' } })
        client.emit('message', incoming('text', { extendedTextMessage: { text: 'hello @11', contextInfo } }, key))
        const receipt = await adapter.forwardMessage(request('text'))
        assert.deepEqual(client.calls.at(-1), { chatId: destination, body: { conversation: 'hello @11' }, options: { forward: { score: 4 }, mentions: ['11@lid'] } })
        assert.ok(receipt.id)
        await adapter.forwardMessage({ chatId, source: { chatId: destination, messageId: receipt.id, fromMe: true } })
        assert.equal(client.calls.at(-1).options.forward.score, 5)
        const media = { caption: 'caption @11', mimetype: 'image/jpeg', directPath: '/media', mediaKey: new Uint8Array([1, 2]), contextInfo }
        client.emit('message', incoming('image', { imageMessage: media, senderKeyDistributionMessage: {} }, key))
        const forwarded = await adapter.forwardMessage(request('image'))
        assert.deepEqual(client.calls.at(-1), { chatId: destination, body: { imageMessage: { ...media, contextInfo: undefined } }, options: { forward: { score: 4 }, mentions: ['11@lid'] } })
        assert.equal(media.contextInfo, contextInfo)
        await assert.rejects(adapter.forwardMessage({ chatId, source: { chatId: destination, messageId: forwarded.id, fromMe: true } }), /forwarding/)
        for (const [field, part] of [['videoMessage', { caption: 'video' }], ['ptvMessage', {}], ['audioMessage', { ptt: true }], ['stickerMessage', {}], ['documentMessage', { fileName: 'note.txt' }]]) {
            client.emit('message', incoming(field, { [field]: part }, key))
            await adapter.forwardMessage(request(field))
            assert.deepEqual(client.calls.at(-1).body, { [field]: { ...part, contextInfo: undefined } })
        }
        client.emit('message', incoming('document-wrap', { documentWithCaptionMessage: { message: { documentMessage: { caption: 'doc' } } } }, key))
        await adapter.forwardMessage(request('document-wrap'))
        assert.deepEqual(client.calls.at(-1).body, { documentMessage: { caption: 'doc', contextInfo: undefined } })
    } finally { await adapter.stop() }
})

test('forwarding rejects unauthorized, unobserved, protected and expiring sources and stale ACKs', async () => {
    const { adapter, client, ingress } = fixture()
    await adapter.start(ingress); await tick()
    try {
        const chatId = '123@g.us', destination = '2@s.whatsapp.net'
        const key = { remoteJid: chatId, participant: '11@lid', participantAlt: '1@s.whatsapp.net' }
        const request = messageId => ({ chatId: destination, source: { chatId, messageId, fromMe: false, participantId: '11@lid' } })
        client.emit('message', incoming('text', { conversation: 'hello' }, key))
        client.emit('message', incoming('expiring', { conversation: 'temporary' }, key, { expirationSeconds: 3600 }))
        client.emit('message', incoming('expired', { conversation: 'old' }, key, { expirationSeconds: 1, timestampSeconds: 1 }))
        client.emit('message', incoming('ephemeral', { ephemeralMessage: { message: { conversation: 'temporary' } } }, key))
        client.emit('message', incoming('protected', { viewOnceMessage: { message: { imageMessage: {} } } }, key))
        client.emit('message', incoming('selection', { buttonsResponseMessage: { selectedButtonId: 'hello' } }, key))
        client.emit('message', incoming('quote', reply('embedded'), key))
        for (const id of ['expiring', 'expired', 'ephemeral', 'protected', 'selection', 'embedded', 'unknown']) await assert.rejects(adapter.forwardMessage(request(id)))
        await assert.rejects(adapter.forwardMessage({ ...request('text'), chatId: 'status@broadcast' }), /destination/)
        await assert.rejects(adapter.forwardMessage({ ...request('text'), source: { ...request('text').source, participantId: '12@lid' } }), /sender/)
        await assert.rejects(adapter.forwardMessage({ ...request('text'), source: { ...request('text').source, fromMe: true } }), /sender/)
        assert.equal(client.calls.length, 0)
        const sent = await adapter.sendText({ chatId: destination, text: 'before' })
        await adapter.mutateMessage({ kind: 'edit', chatId: destination, messageId: sent.id, fromMe: true, text: 'after' })
        await adapter.forwardMessage({ chatId, source: { chatId: destination, messageId: sent.id, fromMe: true } })
        assert.deepEqual(client.calls.at(-1).body, { conversation: 'after' })
        client.message.send = async () => ({ id: 'failed', ack: { error: '403' } })
        await assert.rejects(adapter.forwardMessage(request('text')), /acknowledge/)
        await assert.rejects(adapter.forwardMessage({ chatId, source: { chatId: destination, messageId: 'failed', fromMe: true } }), /unknown/)
        let finish
        client.message.send = () => new Promise(resolve => { finish = resolve })
        const pending = adapter.forwardMessage(request('text'))
        const rejected = assert.rejects(pending, { code: 'NOT_READY' })
        await adapter.stop(); finish({ id: 'late' }); await rejected
    } finally { await adapter.stop() }
})

test('compiled Yabai command resends through Zapo without adapter-specific application code', async () => {
    const { Yabai } = await import('yabai')
    const client = new Client()
    const transport = createTransport({ auth: client.store })
    let result
    const app = new Yabai({ transport }).withOptions({ prefix: '!' })
        .command('forward', c => c.action(async ctx => { result = await ctx.resend({}, { to: '2@s.whatsapp.net' }) }))
        .compile().prism()
    await app.run(); await tick()
    try {
        client.emit('message', incoming('source', { imageMessage: { caption: '!forward', mimetype: 'image/jpeg' } }))
        for (let i = 0; i < 10; i++) await tick()
        assert.equal(result?.key.id, 'sent-1')
        assert.equal(client.calls.length, 1)
        assert.deepEqual(client.calls[0], { chatId: '2@s.whatsapp.net', body: { imageMessage: { caption: '!forward', mimetype: 'image/jpeg', contextInfo: undefined } }, options: { forward: { score: 1 } } })
    } finally { await app.stop() }
})


function groupOperations(client) {
    const calls = []
    let outcomes
    for (const action of ['add', 'remove', 'promote', 'demote']) {
        client.group[`${action}Participants`] = async (jid, participants) => {
            calls.push([action, jid, [...participants]])
            return outcomes ?? participants.map(jid => ({ jid, status: 'ok', code: 200 }))
        }
    }
    client.group.setSetting = async (...args) => { calls.push(['setting', ...args]) }
    client.group.queryInviteCode = async jid => { calls.push(['invite', jid]); return 'Abc_123-xyz' }
    return { calls, set outcomes(value) { outcomes = value } }
}

test('group administration maps all participant actions, settings and invite lookup', async () => {
    const { adapter, client, ingress } = fixture()
    const { calls } = groupOperations(client)
    await adapter.start(ingress)
    try {
        const jid = '123@g.us', participants = Object.freeze(['1@s.whatsapp.net', '22@lid'])
        for (const action of ['add', 'remove', 'promote', 'demote']) await adapter.groupParticipantsUpdate(jid, participants, action)
        for (const setting of ['announcement', 'not_announcement', 'locked', 'unlocked']) await adapter.groupSettingUpdate(jid, setting)
        assert.equal(await adapter.groupInviteCode(jid), 'Abc_123-xyz')
        assert.deepEqual(calls, [
            ...['add', 'remove', 'promote', 'demote'].map(action => [action, jid, participants]),
            ['setting', jid, 'announcement', true], ['setting', jid, 'announcement', false],
            ['setting', jid, 'restrict', true], ['setting', jid, 'restrict', false], ['invite', jid],
        ])
    } finally { await adapter.stop() }
})

test('group participant results require complete distinct successful acknowledgements with verified aliases', async () => {
    const { adapter, client, ingress } = fixture()
    const ops = groupOperations(client)
    await adapter.start(ingress)
    try {
        const jid = '123@g.us', participants = ['1@s.whatsapp.net', '22@lid']
        const ok = (jid, extra = {}) => ({ jid, status: 'ok', code: 200, ...extra })
        const run = () => adapter.groupParticipantsUpdate(jid, participants, 'add')
        ops.outcomes = [ok('22@lid'), ok('11@lid', { phoneNumber: '1@s.whatsapp.net' })]
        await run()
        for (const results of [
            [], [ok('22@lid')], [ok('1@s.whatsapp.net'), ok('22@lid', { status: 'error', code: 403 })],
            [ok('1@s.whatsapp.net'), ok('22@lid', { code: 409 })],
            [ok('1@s.whatsapp.net'), ok('1@s.whatsapp.net')], [ok('1@s.whatsapp.net'), ok('33@lid')],
            [ok('11@lid'), ok('22@lid')],
            [ok('1@s.whatsapp.net', { phoneNumber: '3@s.whatsapp.net' }), ok('22@lid')],
            [ok('1@s.whatsapp.net'), ok('22@lid', { phoneNumber: '1@s.whatsapp.net' })],
        ]) {
            ops.outcomes = results
            await assert.rejects(run, /participant/)
        }
    } finally { await adapter.stop() }
})

test('group administration rejects invalid requests before native calls and propagates native failures', async () => {
    const { adapter, client, ingress } = fixture()
    const { calls } = groupOperations(client)
    const jid = '123@g.us'
    await assert.rejects(adapter.groupInviteCode(jid), { code: 'NOT_READY' })
    await adapter.start(ingress)
    try {
        for (const [chat, ids, action] of [
            ['1@s.whatsapp.net', ['22@lid'], 'add'], [jid, [], 'add'], [jid, ['bad'], 'add'],
            [jid, ['22:1@lid'], 'add'], [jid, ['22@lid', '22@lid'], 'add'], [jid, ['22@lid'], 'ban'],
        ]) await assert.rejects(adapter.groupParticipantsUpdate(chat, ids, action), TypeError)
        await assert.rejects(adapter.groupSettingUpdate(jid, 'invalid'), TypeError)
        await assert.rejects(adapter.groupSettingUpdate('1@s.whatsapp.net', 'locked'), TypeError)
        await assert.rejects(adapter.groupInviteCode('1@s.whatsapp.net'), TypeError)
        assert.equal(calls.length, 0)
        const denied = new Error('403 not authorized')
        client.group.setSetting = async () => { throw denied }
        client.group.removeParticipants = async () => { throw denied }
        await assert.rejects(adapter.groupSettingUpdate(jid, 'locked'), error => error === denied)
        await assert.rejects(adapter.groupParticipantsUpdate(jid, ['22@lid'], 'remove'), error => error === denied)
        for (const value of ['', 'https://example.com', 'bad code', undefined]) {
            client.group.queryInviteCode = async () => value
            await assert.rejects(adapter.groupInviteCode(jid), /invite code/)
        }
    } finally { await adapter.stop() }
})

test('group operations reject late results after transport stop', async () => {
    const { adapter, client, ingress } = fixture()
    await adapter.start(ingress)
    const pending = []
    client.group.addParticipants = () => new Promise(resolve => pending.push(() => resolve([{ jid: '22@lid', status: 'ok', code: 200 }])))
    client.group.setSetting = () => new Promise(resolve => pending.push(resolve))
    client.group.queryInviteCode = () => new Promise(resolve => pending.push(() => resolve('code')))
    const jid = '123@g.us'
    const rejected = [adapter.groupParticipantsUpdate(jid, ['22@lid'], 'add'), adapter.groupSettingUpdate(jid, 'locked'), adapter.groupInviteCode(jid)]
        .map(promise => assert.rejects(promise, { code: 'NOT_READY' }))
    assert.equal(pending.length, 3)
    await adapter.stop()
    pending.forEach(resolve => resolve())
    await Promise.all(rejected)
})

test('compiled Yabai group command uses existing chat API and invalidates metadata on success and partial failure', async () => {
    const { Yabai } = await import('yabai')
    const client = new Client()
    const ops = groupOperations(client)
    const transport = createTransport({ auth: client.store })
    const results = []
    const app = new Yabai({ transport }).withOptions({ prefix: '!' })
        .command('admin', c => c.action(async ({ chat }) => {
            results.push([await chat.promote(['11@lid', '22@lid']), await chat.getInviteCode()])
        }))
        .compile().prism()
    await app.run(); await tick()
    try {
        const jid = '123@g.us', key = { remoteJid: jid, participant: '11@lid', participantAlt: '1@s.whatsapp.net' }
        client.emit('message', incoming('admin-1', { conversation: '!admin' }, key))
        for (let i = 0; i < 10; i++) await tick()
        assert.deepEqual(results, [[true, 'Abc_123-xyz']])
        assert.equal(app.caches.groups.get(jid), undefined)
        ops.outcomes = [{ jid: '11@lid', status: 'ok', code: 200 }, { jid: '22@lid', status: 'error', code: 403 }]
        client.emit('message', incoming('admin-2', { conversation: '!admin' }, key))
        for (let i = 0; i < 10; i++) await tick()
        assert.deepEqual(results, [[true, 'Abc_123-xyz'], [false, 'Abc_123-xyz']])
        assert.equal(app.caches.groups.get(jid), undefined)
    } finally { await app.stop() }
})


test('interactive delivery maps buttons and lists to native protobufs; selection ids round trip', async () => {
    const { adapter, client, ingress, events } = fixture()
    await adapter.start(ingress); await tick()
    try {
        const chatId = '1@s.whatsapp.net'
        client.emit('message', incoming('menu-request', { conversation: '!menu' }))
        const choices = [{ id: '!ping', title: 'Ping' }, { id: '!help', title: 'Help' }]
        assert.deepEqual(await adapter.sendInteractive({ chatId, kind: 'button', text: 'Menu', choices, quoteId: 'menu-request', mentions: ['11@lid'] }), { id: 'sent-1' })
        assert.deepEqual(client.calls[0], { chatId, body: { buttonsMessage: { contentText: 'Menu', headerType: 1, buttons: [
            { buttonId: '!ping', buttonText: { displayText: 'Ping' }, type: 1 },
            { buttonId: '!help', buttonText: { displayText: 'Help' }, type: 1 },
        ] } }, options: { contextInfo: { mentionedJids: ['11@lid'] }, quote: { id: 'menu-request', remoteJid: chatId, participant: chatId, message: { conversation: '!menu' } } } })
        await adapter.sendInteractive({ chatId: '123@g.us', kind: 'list', text: 'Menu', choices })
        assert.deepEqual(client.calls[1], { chatId: '123@g.us', body: { listMessage: { description: 'Menu', buttonText: 'Choose', listType: 1, sections: [{ rows: [{ rowId: '!ping', title: 'Ping' }, { rowId: '!help', title: 'Help' }] }] } }, options: {} })
        client.emit('message', incoming('button-response', { buttonsResponseMessage: { selectedButtonId: '!ping', selectedDisplayText: 'Ping' } }))
        client.emit('message', incoming('list-response', { listResponseMessage: { singleSelectReply: { selectedRowId: '!help' } } }, { remoteJid: '123@g.us', participant: '11@lid', participantAlt: '1@s.whatsapp.net' }))
        assert.deepEqual(events.messages.slice(1).map(m => [m.text, m.selection]), [['!ping', { kind: 'button', id: '!ping' }], ['!help', { kind: 'list', id: '!help' }]])
        const target = { chatId, messageId: 'sent-1', fromMe: true }
        await assert.rejects(adapter.mutateMessage({ ...target, kind: 'edit', text: 'no' }), /editing non-text/)
        await assert.rejects(adapter.forwardMessage({ chatId, source: target }), /forwarding/)
        await assert.rejects(adapter.sendText({ chatId, text: 'no', quoteId: 'sent-1' }), /unobserved/)
        await adapter.mutateMessage({ ...target, kind: 'reaction', text: '👍' })
        assert.equal(client.calls[2].body.type, 'reaction')
    } finally { await adapter.stop() }
})

test('interactive delivery rejects malformed requests, failed acknowledgements and stale sessions', async () => {
    const { adapter, client, ingress } = fixture()
    const request = { chatId: '1@s.whatsapp.net', kind: 'button', text: 'Menu', choices: [{ id: 'one', title: 'One' }] }
    await assert.rejects(adapter.sendInteractive(request), { code: 'NOT_READY' })
    await adapter.start(ingress); await tick()
    try {
        for (const change of [{ kind: 'unknown' }, { text: '' }, { choices: [] }, { choices: [null] },
            { choices: [{ id: 'x', title: ' ' }] }, { choices: [{ id: 'x', title: 'X' }, { id: 'x', title: 'Y' }] },
            { choices: Array.from({ length: 4 }, (_, i) => ({ id: String(i), title: 'Choice' })) },
            { kind: 'list', choices: Array.from({ length: 11 }, (_, i) => ({ id: String(i), title: 'Choice' })) },
            { chatId: 'invalid' }]) await assert.rejects(adapter.sendInteractive({ ...request, ...change }), error => error instanceof TypeError || error instanceof RangeError)
        await assert.rejects(adapter.sendInteractive({ ...request, quoteId: 'missing' }), /unobserved/)
        assert.equal(client.calls.length, 0)
        client.message.send = async () => ({ id: 'failed', ack: { error: 'rejected' } })
        await assert.rejects(adapter.sendInteractive(request), /acknowledge/)
        await assert.rejects(adapter.mutateMessage({ chatId: request.chatId, messageId: 'failed', fromMe: true, kind: 'delete' }), /unknown or expired/)
        let resolve
        client.message.send = () => new Promise(r => { resolve = r })
        const rejected = assert.rejects(adapter.sendInteractive(request), { code: 'NOT_READY' })
        await adapter.stop(); resolve({ id: 'late' }); await rejected
    } finally { await adapter.stop() }
})

test('compiled application sends interactive choices and routes native selection through the existing contract', async () => {
    const { Yabai } = await import('yabai')
    const client = new Client()
    const transport = createTransport({ auth: client.store })
    const app = new Yabai({ transport }).withOptions({ prefix: '!' })
        .command('menu', c => c.action(ctx => ctx.send({ interactive: { kind: 'button', text: 'Menu', choices: [{ id: '!ping', title: 'Ping' }] } })))
        .command('ping', c => c.action('Pong!'))
        .compile().prism()
    await app.run(); await tick()
    try {
        client.emit('message', incoming('menu', { conversation: '!menu' }))
        for (let i = 0; i < 10; i++) await tick()
        assert.equal(client.calls[0].body.buttonsMessage.buttons[0].buttonId, '!ping')
        client.emit('message', incoming('selection', { buttonsResponseMessage: { selectedButtonId: '!ping', selectedDisplayText: 'Ping' } }))
        for (let i = 0; i < 10; i++) await tick()
        assert.deepEqual(client.calls[1].body, { type: 'text', text: 'Pong!' })
    } finally { await app.stop() }
})
