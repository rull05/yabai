import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { test } from 'node:test'
import { setImmediate as tick, setTimeout as delay } from 'node:timers/promises'
import { DisconnectReason } from 'baileys'
import { createBaileysTransport } from 'yabai/baileys'
import { Command, Yabai } from 'yabai/core'

const bot = { id: '9@lid', phone: '900@s.whatsapp.net' }
const alice = { id: '1@lid', phone: '100@s.whatsapp.net' }
const group = '123@g.us'
function fixture(options = {}) {
    const sockets = [], sent = [], ops = []
    let removed = 0, saves = 0, role = 'admin', operationStatus = '200'
    const auth = { state: { creds: {}, keys: {} }, async saveCreds() { saves++ }, async removeCreds() { removed++ } }
    const adapter = createBaileysTransport({ identity: bot, auth, startupTimeout: 1500, ...options }, ({ logger }) => {
        const socket = {
            ev: new EventEmitter(), ws: new EventEmitter(), logger,
            user: { id: '900:4@s.whatsapp.net', lid: bot.id },
            end() { socket.ended = true },
            async sendMessage(jid, message, opts) {
                sent.push({ jid, message, quote: opts?.quoted })
                return { key: { remoteJid: jid, fromMe: true, id: `out-${sent.length}` }, message: { conversation: message.text } }
            },
            async groupMetadata(jid) {
                return { id: jid, subject: 'test', participants: [
                    { id: bot.id, phoneNumber: bot.phone, admin: 'admin' },
                    { id: alice.id, phoneNumber: alice.phone, admin: role },
                ] }
            },
            async groupParticipantsUpdate(jid, ids, action) {
                ops.push([jid, ids, action]); return ids.map(id => ({ jid: id, status: operationStatus }))
            },
        }
        sockets.push(socket)
        return socket
    })
    const app = new Yabai({ transport: adapter }).prism().usePrefix('!')
    return { adapter, app, sockets, sent, ops, setRole: value => { role = value }, failMutation: () => { operationStatus = '403' }, get removed() { return removed }, get saves() { return saves } }
}
function msg(id, text, chat = alice.phone) {
    return { key: { remoteJid: chat, id, ...(chat === group ? { participant: alice.id, participantAlt: alice.phone } : { remoteJidAlt: alice.id }) }, message: { conversation: text } }
}
function receive(socket, ...messages) {
    return socket.ev.listeners('messages.upsert')[0]({ type: 'notify', messages })
}
async function start(f) {
    const opening = f.app.run()
    await tick()
    const socket = f.sockets.at(-1)
    socket.ev.emit('connection.update', { connection: 'open' })
    await opening
    return socket
}

test('opt-in Baileys sends exact native quotes and normalizes batched text, selections and reactions', async () => {
    const f = fixture(), answers = []
    f.app.scheduler({ limit: 1 }).compile()
        .register(new Command().name('echo').action('hello @100'))
        .register(new Command().name('ask').requires('basic').action(async ({ conversation }) => {
            answers.push(await conversation.waitFor({ timeout: 500 }))
        }))
        .register(new Command().name('vote').requires('basic').action(async ({ conversation }) => {
            answers.push(await conversation.waitForReaction('poll', { timeout: 500 }))
        }))
    const socket = await start(f)
    try {
        const incoming = msg('echo', '!echo')
        await receive(socket, incoming)
        assert.deepEqual(f.sent, [{ jid: alice.phone, message: { text: 'hello @100', mentions: [alice.phone] }, quote: incoming }])
        const choice = msg('choice', '')
        choice.message = { buttonsResponseMessage: { selectedButtonId: 'yes' } }
        await receive(socket, msg('ask', '!ask', group), { ...choice, key: { ...msg('choice', '', group).key } })
        const waiting = receive(socket, msg('vote', '!vote'))
        await tick()
        socket.ev.emit('messages.reaction', [{
            key: { remoteJid: alice.phone, id: 'poll' }, reaction: { key: msg('react', '').key, text: '👍' },
        }])
        await waiting
        assert.deepEqual(answers, ['yes', '👍'])
        socket.ev.emit('creds.update')
        await tick()
        assert.equal(f.saves, 1)
    } finally { await f.app.stop() }
    await receive(socket, msg('late', '!echo'))
    assert.equal(f.sent.length, 1)
    assert.equal(socket.ended, true)
})

test('normalized Baileys reconnect clears cached permissions and ignores the replaced socket', async () => {
    const f = fixture()
    f.app.register(new Command().name('admin').guard(({ sender }) => sender.isAdmin()).action('allowed'))
    const first = await start(f)
    try {
        await receive(first, msg('before', '!admin', group))
        assert.equal(f.sent.length, 1)
        f.setRole(null)
        first.ev.emit('connection.update', { connection: 'close' })
        for (let i = 0; i < 100 && f.sockets.length === 1; i++) await delay(20)
        const next = f.sockets[1]
        assert.ok(next, 'Baileys should reconnect after a transient close')
        next.ev.emit('connection.update', { connection: 'open' })
        await receive(first, msg('stale', '!admin', group))
        await receive(next, msg('after', '!admin', group))
        assert.equal(f.sent.length, 1)
        next.ev.emit('connection.update', { connection: 'close', lastDisconnect: { error: { output: { statusCode: DisconnectReason.loggedOut } } } })
        await tick()
        assert.equal(f.removed, 1)
        await assert.rejects(f.adapter.sendText({ chatId: alice.phone, text: 'offline' }), /not connected/)
    } finally { await f.app.stop() }
})

test('startup rejects an unexpected identity and shuts down an unopened socket on timeout', async () => {
    const wrong = fixture({ identity: { id: '8@lid' } })
    const opening = wrong.app.run()
    const rejected = assert.rejects(opening, /expected identity/)
    await tick()
    wrong.sockets[0].ev.emit('connection.update', { connection: 'open' })
    await rejected
    assert.equal(wrong.sockets[0].ended, true)
    const slow = fixture({ startupTimeout: 25 })
    await assert.rejects(slow.app.run(), /startup timed out/)
    assert.equal(slow.sockets[0].ended, true)
})

test('participant updates do not report success when Baileys returns a failed status', async () => {
    const f = fixture()
    await start(f)
    try {
        await f.adapter.groupParticipantsUpdate(group, [alice.id], 'remove')
        f.failMutation()
        await assert.rejects(f.adapter.groupParticipantsUpdate(group, [alice.id], 'remove'), /rejected/)
        assert.deepEqual(f.ops, [[group, [alice.id], 'remove'], [group, [alice.id], 'remove']])
    } finally { await f.app.stop() }
})
