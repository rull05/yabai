import assert from 'node:assert/strict'
import { test } from 'node:test'
import { EventEmitter } from 'node:events'
import { buildAdapter } from '../dist/baileys/adapter.js'
import { DisconnectReason } from 'baileys'
const logger = { info() {}, warn() {}, error() {} }
const tick = () => new Promise(resolve => setImmediate(resolve))
function fixture(auth = Promise.resolve({ state: { creds: {}, keys: {} }, saveCreds: async () => {} })) {
  const sockets = []
  const inst = Object.assign(new EventEmitter(), { authState: auth, config: {}, logger, caches: { groups: new Map() }, handle() {} })
  const adapter = buildAdapter(inst, () => {
    const ev = new EventEmitter()
    const conn = { ev, ws: new EventEmitter(), logger, authState: { creds: {} }, end() { ev.emit('connection.update', { connection: 'close' }) } }
    sockets.push(conn)
    return conn
  })
  return { adapter, sockets, inst }
}

test('concurrent connect calls share a socket, stop cancels reconnect', async () => {
  const { adapter, sockets } = fixture()
  await Promise.all([adapter.connect(), adapter.connect()])
  assert.equal(sockets.length, 1)
  sockets[0].ev.emit('connection.update', { connection: 'close' })
  await adapter.disconnect()
  await new Promise(resolve => setTimeout(resolve, 1100))
  assert.equal(sockets.length, 1)
  assert.equal(adapter.connection, null)
})

test('stop during authentication prevents stale socket creation', async () => {
  let resolveAuth
  const auth = new Promise(resolve => { resolveAuth = resolve })
  const { adapter, sockets } = fixture(auth)
  const pending = adapter.connect()
  await adapter.disconnect()
  resolveAuth({ state: { creds: {}, keys: {} }, saveCreds: async () => {} })
  await pending
  assert.equal(sockets.length, 0)
})

test('logout clears auth and does not reconnect', async () => {
  let removed = 0
  const { adapter, sockets } = fixture(Promise.resolve({ state: { creds: {}, keys: {} }, saveCreds: async () => {}, removeCreds: async () => { removed++ } }))
  await adapter.connect()
  sockets[0].ev.emit('connection.update', { connection: 'close', lastDisconnect: { error: { output: { statusCode: DisconnectReason.loggedOut } } } })
  await tick()
  assert.equal(removed, 1)
  assert.equal(adapter.connection, null)
})
