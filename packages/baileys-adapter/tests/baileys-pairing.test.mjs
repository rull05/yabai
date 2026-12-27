import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { buildSocketConnection } from '../dist/baileys/socket.js'

function fixture(registered = false) {
    const sockets = [], configs = [], requests = [], codes = [], errors = [], warnings = []
    const logger = {
        info() {}, debug() {}, trace() {}, fatal() {}, child() { return this },
        warn(...args) { warnings.push(args) }, error(...args) { errors.push(args) },
    }
    const auth = { state: { creds: { registered }, keys: {} }, async saveCreds() {} }
    let request = async () => 'TESTCODE'
    const options = { auth, config: { logger }, observeSocket() {} }
    const connection = buildSocketConnection(options, config => {
        configs.push(config)
        const socket = {
            ev: new EventEmitter(), ws: new EventEmitter(), logger: config.logger,
            authState: config.auth, end() {},
            async requestPairingCode(number) { requests.push(number); return request() },
        }
        sockets.push(socket)
        return socket
    })
    return { connection, options, logger, sockets, configs, requests, codes, errors, warnings,
        setRequest(fn) { request = fn },
        configure(number = '628123456789') {
            options.config.connectTimeoutMs = 12345
            options.pairing = { number, onCode: code => codes.push(code) }
        },
    }
}
const update = (socket, value = { qr: 'fixture' }) => socket.ev.listeners('connection.update')[0](value)

test('native socket reads adapter configuration at startup and refreshes it on reconnect', async t => {
    const f = fixture()
    t.after(() => f.connection.disconnect())
    f.configure('+628123456789')
    await f.connection.connect()
    assert.equal(f.configs[0].logger, f.logger)
    assert.equal(f.configs[0].connectTimeoutMs, 12345)
    assert.equal(f.configs[0].printQRInTerminal, false)
    await Promise.all([update(f.sockets[0]), update(f.sockets[0])])
    assert.deepEqual(f.requests, ['628123456789'])
    assert.deepEqual(f.codes, ['TESTCODE'])
    f.options.config.connectTimeoutMs = 23456
    f.options.pairing = { number: '628987654321', onCode: code => f.codes.push(code) }
    await update(f.sockets[0], { connection: 'close' })
    for (let i = 0; i < 150 && f.sockets.length < 2; i++) await delay(20)
    assert.equal(f.sockets.length, 2)
    assert.equal(f.configs[1].connectTimeoutMs, 23456)
    await update(f.sockets[0])
    await update(f.sockets[1])
    assert.deepEqual(f.requests, ['628123456789', '628987654321'])
})

test('explicit pairing never renders QR for registered credentials; QR mode requires an explicit callback', async t => {
    const f = fixture(true), qr = fixture()
    const logs = t.mock.method(console, 'log', () => {})
    t.after(async () => { await f.connection.disconnect(); await qr.connection.disconnect() })
    f.configure()
    await f.connection.connect()
    await update(f.sockets[0]); await update(f.sockets[0])
    assert.equal(f.requests.length, 0)
    assert.equal(f.warnings.length, 1)
    assert.equal(logs.mock.callCount(), 0)
    await qr.connection.connect()
    await update(qr.sockets[0])
    assert.equal(logs.mock.callCount(), 0)
    const qrs = []
    qr.options.onQr = value => qrs.push(value)
    await update(qr.sockets[0])
    assert.deepEqual(qrs, ['fixture'])
    assert.equal(logs.mock.callCount(), 0)
})

test('invalid explicit pairing configuration fails before creating a socket', async t => {
    const f = fixture()
    t.after(() => f.connection.disconnect())
    for (const number of ['', 'abc', '0123456789']) {
        f.configure(number)
        await assert.rejects(f.connection.connect(), /Pairing requires/)
        assert.equal(f.sockets.length, 0)
    }
})

test('failed pairing request is reported and retried without rendering QR', async t => {
    const f = fixture()
    const logs = t.mock.method(console, 'log', () => {})
    t.after(() => f.connection.disconnect())
    f.configure()
    f.setRequest(async () => { throw new Error('fixture pairing failure') })
    await f.connection.connect()
    await update(f.sockets[0])
    assert.equal(f.errors.length, 1)
    assert.equal(logs.mock.callCount(), 0)
    f.setRequest(async () => 'TESTCODE')
    await update(f.sockets[0]); await update(f.sockets[0])
    assert.equal(f.requests.length, 2)
    assert.deepEqual(f.codes, ['TESTCODE'])
})

test('a pairing code completing after disconnect is not delivered', async t => {
    const f = fixture()
    t.after(() => f.connection.disconnect())
    f.configure()
    let resolve
    f.setRequest(() => new Promise(done => { resolve = done }))
    await f.connection.connect()
    const pending = update(f.sockets[0])
    await f.connection.disconnect()
    resolve('STALECODE')
    await pending
    assert.deepEqual(f.codes, [])
})


test('pairing codes are not printed without an explicit callback', async t => {
    const f = fixture()
    const logs = t.mock.method(console, 'log', () => {})
    t.after(() => f.connection.disconnect())
    f.options.pairing = { number: '628123456789' }
    await f.connection.connect()
    await update(f.sockets[0])
    assert.deepEqual(f.requests, ['628123456789'])
    assert.equal(logs.mock.callCount(), 0)
})
