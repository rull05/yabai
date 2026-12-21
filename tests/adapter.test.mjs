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
  const { isBaileysSocket } = await import('../dist/baileys/index.js')
  assert.equal(isBaileysSocket(sockets[0]), true)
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

test('same-batch collector can bypass intervening commands without starting them early', async () => {
  const { Yabai, Command } = await import('../dist/index.js')
  let socket
  const app = new Yabai({ auth: { state: { creds: {}, keys: {} } }, baileys: inst =>
    buildAdapter(inst, () => socket = { ev: new EventEmitter(), ws: new EventEmitter(), logger, end() {} })
  }).usePrefix('!').useContextMode('prism').scheduler({ limit: 1 })
  const seen = []
  app.register(new Command().name('ask').requires('basic').action(async ({ conversation }) => {
    seen.push(await conversation.waitFor({ filter: text => text === 'yes', timeout: 500 }))
  })).register(new Command().name('next').requires('basic').action(() => { seen.push('next') }))
  await app.run()
  const messages = ['!ask', '!next', 'yes'].map((text, i) => ({
    key: { remoteJid: '123@g.us', participant: '42@s.whatsapp.net', id: String(i) },
    message: { conversation: text },
  }))
  await socket.ev.listeners('messages.upsert')[0]({ type: 'notify', messages })
  assert.deepEqual(seen, ['yes', 'next'])
  await app.stop()
})

test('adapter emits normalized membership and reaction events only on the active socket', async () => {
  const { adapter, inst, sockets } = fixture()
  const seen = []
  for (const event of ['reaction', 'group.join', 'group.leave']) inst.on(event, value => seen.push(value))
  await adapter.connect()
  const ev = sockets[0].ev
  const update = { id: 'group', participants: [{ id: 'member' }] }
  ev.emit('group-participants.update', { ...update, action: 'add' })
  ev.emit('group-participants.update', { ...update, action: 'promote' })
  ev.emit('messages.reaction', [{ key: { remoteJid: 'group', id: 'target' }, reaction: { text: '👍' } }])
  await adapter.disconnect()
  ev.emit('group-participants.update', { ...update, action: 'remove' })
  assert.deepEqual(seen, [{ chatId: 'group', participantIds: ['member'] }, { chatId: 'group', messageId: 'target', text: '👍' }])
})

test('reaction steps match actor and target, ignore removals, and deduplicate event/upsert delivery', async () => {
  const { Yabai, Command } = await import('../dist/index.js')
  let socket
  const app = new Yabai({ auth: { state: { creds: {}, keys: {} } }, baileys: inst =>
    buildAdapter(inst, () => socket = { ev: new EventEmitter(), ws: new EventEmitter(), logger, end() {} })
  }).usePrefix('!').useContextMode('prism').scheduler({ limit: 1 })
  const answers = []
  app.register(new Command().name('vote').requires('basic').action(async ({ conversation }) => {
    const options = { timeout: 1000, filter: emoji => emoji === '👍' || emoji === '👎' }
    answers.push(await conversation.waitForReaction('poll', options))
    answers.push(await conversation.waitForReaction('poll', options))
  }))
  await app.run()
  try {
    const actor = { remoteJid: '123@g.us', participant: '42@s.whatsapp.net', id: 'first' }
    const target = { remoteJid: actor.remoteJid, id: 'poll', fromMe: true }
    const notify = (key, text, message = target) =>
      socket.ev.emit('messages.reaction', [{ key: message, reaction: { key, text } }])
    const command = app.handle({ key: { ...actor, id: 'cmd' }, message: { conversation: '!vote' } }, socket)
    await tick()
    notify({ ...actor, participant: '11@s.whatsapp.net' }, '👎')
    notify({ ...actor, participant: undefined }, '👎')
    notify({ ...actor, fromMe: true }, '👎')
    notify(actor, '👎', { ...target, remoteJid: '456@g.us' })
    notify(actor, '👎', { ...target, id: 'another' })
    notify(actor, '')
    notify(actor, '🤔')
    await app.handle({ key: { ...actor, id: 'text' }, message: { conversation: '👎' } }, socket)
    assert.deepEqual(answers, [])
    notify(actor, '👍')
    await tick()
    assert.deepEqual(answers, ['👍'])
    const raw = { reactionMessage: { key: target, text: '👍' } }
    await app.handle({ key: actor, message: raw }, socket)
    notify(actor, '👍')
    await app.handle({ key: { ...actor, id: 'second' }, message: { reactionMessage: { key: target, text: '👎' } } }, socket)
    await command
    assert.deepEqual(answers, ['👍', '👎'])
    assert.deepEqual(app.getConversationStats(), { sessions: 0, waiters: 0 })
  } finally { await app.stop() }
})
