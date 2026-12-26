import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { test } from 'node:test'
import { setImmediate as tick, setTimeout as delay } from 'node:timers/promises'
import { buildSocketConnection } from '../dist/baileys/socket.js'

function deferred() {
    let resolve, reject
    const promise = new Promise((yes, no) => { resolve = yes; reject = no })
    return { promise, resolve, reject }
}

function fixture(overrides = {}) {
    const sockets = [], configs = [], logs = [], terminal = []
    const logger = Object.fromEntries(['info', 'warn', 'error'].map(level => [level, (...args) => logs.push({ level, args })]))
    const auth = { state: { creds: { registered: true }, keys: {} }, async saveCreds() {}, async removeCreds() {} }
    const options = { auth, config: { logger }, observeSocket() {}, onTerminalClose: code => terminal.push(code), ...overrides }
    const connection = buildSocketConnection(options, config => {
        configs.push(config)
        const socket = { ev: new EventEmitter(), ws: new EventEmitter(), logger, authState: config.auth, ended: 0,
            end() { socket.ended++ }, async requestPairingCode() { return 'TESTCODE' } }
        sockets.push(socket)
        return socket
    })
    return { connection, options, sockets, configs, logs, terminal, auth }
}
const emit = (socket, value) => socket.ev.emit('connection.update', value)
const close = (socket, code) => emit(socket, { connection: 'close', lastDisconnect: { error: { output: { statusCode: code }, message: 'secret fixture' } } })
const waitFor = async predicate => {
    for (let i = 0; i < 100 && !predicate(); i++) await delay(20)
    assert.ok(predicate(), 'expected lifecycle transition')
}

test('Yabai owns socket reconnection and rejects unsupported manual-connect mode', async t => {
    const f = fixture()
    t.after(() => f.connection.disconnect())
    f.options.config.autoConnect = false
    await assert.rejects(f.connection.connect(), /autoConnect/)
    assert.equal(f.sockets.length, 0)
    delete f.options.config.autoConnect
    await f.connection.connect()
    assert.equal(f.configs[0].autoConnect, true)
})

test('terminal disconnects stop retrying, report safe diagnostics and preserve credentials except logout', async t => {
    for (const code of [401, 403, 411, 440]) {
        const f = fixture()
        t.after(() => f.connection.disconnect())
        let removed = 0
        f.auth.removeCreds = async () => { removed++ }
        await f.connection.connect()
        close(f.sockets[0], code)
        await tick()
        assert.equal(f.connection.connection, null)
        assert.deepEqual(f.terminal, [code])
        assert.equal(removed, code === 401 ? 1 : 0)
        const diagnostic = f.logs.find(({ args }) => args[0]?.statusCode === code)
        assert.equal(diagnostic?.args[0]?.retry, false)
        assert.ok(!JSON.stringify(f.logs).includes('secret fixture'))
        if (code === 440) {
            await delay(1100)
            assert.equal(f.sockets.length, 1, 'replacement must not trigger a reconnect loop')
        }
        // Explicitly starting again remains possible; terminal close itself does not start a replacement.
        await f.connection.connect()
        assert.equal(f.sockets.length, 2)
    }
})

test('restart-required reconnect waits for accepted credential saves and skips ordinary backoff once', async t => {
    const f = fixture(), gate = deferred()
    t.after(() => { gate.resolve(); return f.connection.disconnect() })
    let saved = false
    f.auth.saveCreds = async () => { await gate.promise; saved = true }
    await f.connection.connect()
    f.sockets[0].ev.emit('creds.update')
    close(f.sockets[0], 515)
    await delay(30)
    assert.equal(f.sockets.length, 1)
    assert.equal(f.logs.find(({ args }) => args[0]?.statusCode === 515)?.args[0]?.retryDelayMs, 0)
    gate.resolve()
    await waitFor(() => f.sockets.length === 2)
    assert.equal(saved, true)
    close(f.sockets[1], 515)
    assert.ok(f.logs.at(-1).args[0].retryDelayMs > 0, 'repeated restart must back off')
})

test('credential writes are serialized and logout removal follows all accepted saves', async t => {
    const f = fixture(), gate = deferred(), order = []
    t.after(() => { gate.resolve(); return f.connection.disconnect() })
    let count = 0
    f.auth.saveCreds = async () => {
        const id = ++count
        order.push(`save-${id}-start`)
        if (id === 1) await gate.promise
        order.push(`save-${id}-end`)
    }
    f.auth.removeCreds = async () => { order.push('remove') }
    await f.connection.connect()
    const socket = f.sockets[0]
    socket.ev.emit('creds.update'); socket.ev.emit('creds.update')
    await tick()
    close(socket, 401)
    socket.ev.emit('creds.update')
    await tick()
    assert.deepEqual(order, ['save-1-start'])
    gate.resolve()
    await f.connection.disconnect()
    assert.deepEqual(order, ['save-1-start', 'save-1-end', 'save-2-start', 'save-2-end', 'remove'])
})

test('explicit stop drains accepted saves and a failed save does not block the next one', async t => {
    const f = fixture(), gate = deferred()
    t.after(() => { gate.resolve(); return f.connection.disconnect() })
    let count = 0, stopped = false
    f.auth.saveCreds = async () => { if (++count === 1) { await gate.promise; throw new Error('write failed') } }
    await f.connection.connect()
    f.sockets[0].ev.emit('creds.update'); f.sockets[0].ev.emit('creds.update')
    const stopping = f.connection.disconnect().then(() => { stopped = true })
    await tick()
    assert.equal(count, 1)
    assert.equal(stopped, false)
    gate.resolve()
    await stopping
    assert.equal(count, 2)
    assert.ok(f.logs.some(({ args }) => args[0]?.event === 'creds.update'))
})

test('failed socket setup rolls back the published handle and permits a clean retry', async t => {
    const f = fixture({ observeSocket() { throw new Error('observer failed') } })
    t.after(() => f.connection.disconnect())
    await assert.rejects(f.connection.connect(), /observer failed/)
    assert.equal(f.connection.connection, null)
    assert.equal(f.sockets[0].ended, 1)
    f.options.observeSocket = () => {}
    await f.connection.connect()
    assert.equal(f.connection.connection, f.sockets[1])
})

test('duplicate open events run startup callbacks only once; stale open cannot publish after stop', async t => {
    const gate = deferred()
    let opens = 0, callbacks = 0
    const f = fixture({ async onOpen() { opens++; await gate.promise } })
    t.after(() => { gate.resolve(); return f.connection.disconnect() })
    await f.connection.connect(() => { callbacks++ })
    emit(f.sockets[0], { connection: 'open' }); emit(f.sockets[0], { connection: 'open' })
    assert.equal(opens, 1)
    await f.connection.disconnect()
    gate.resolve()
    await tick()
    assert.equal(callbacks, 0)
})

test('passkey-required notification is reported once without including pairing data', async t => {
    const f = fixture()
    t.after(() => f.connection.disconnect())
    await f.connection.connect()
    emit(f.sockets[0], { passkeyRequired: true }); emit(f.sockets[0], { passkeyRequired: true })
    assert.equal(f.logs.filter(({ args }) => args[0]?.event === 'passkeyRequired').length, 1)
})

test('a failed reconnect from an abandoned generation cannot schedule a retry for the new session', async t => {
    const f = fixture(), oldAuth = deferred()
    // Handle rejection even if the test fails before the reconnect consumes it.
    oldAuth.promise.catch(() => {})
    t.after(() => f.connection.disconnect())
    await f.connection.connect()
    let readOldAuth = false
    Object.defineProperty(f.options, 'auth', { configurable: true, get() { readOldAuth = true; return oldAuth.promise } })
    close(f.sockets[0], 515)
    await waitFor(() => readOldAuth)
    await f.connection.disconnect()
    Object.defineProperty(f.options, 'auth', { value: f.auth })
    await f.connection.connect()
    oldAuth.reject(new Error('abandoned authentication'))
    await tick()
    assert.equal(f.connection.connection, f.sockets[1])
    assert.ok(!f.logs.some(({ args }) => args.includes('Failed to reconnect')))
})
