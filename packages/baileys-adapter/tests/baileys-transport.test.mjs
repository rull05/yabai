import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { text } from 'node:stream/consumers'
import { EventEmitter } from 'node:events'
import { test } from 'node:test'
import { setImmediate as tick, setTimeout as delay } from 'node:timers/promises'
import { DisconnectReason } from 'baileys'
import { createTransport } from '../dist/baileys/normalized.js'
import { Command, Yabai } from 'yabai'

const bot = { id: '9@lid', phone: '900@s.whatsapp.net' }
const alice = { id: '1@lid', phone: '100@s.whatsapp.net' }
const group = '123@g.us'
function fixture({ mapping, ...options } = {}) {
    const sockets = [], sent = [], ops = [], downloads = []
    let removed = 0, saves = 0, role = 'admin', operationStatus = '200'
    const auth = { state: { creds: {}, keys: {} }, async saveCreds() { saves++ }, async removeCreds() { removed++ } }
    const adapter = createTransport({ auth, startupTimeout: 1500, ...options }, ({ logger }) => {
        const socket = {
            ev: new EventEmitter(), ws: new EventEmitter(), logger,
            user: { id: '900:4@s.whatsapp.net', lid: bot.id },
            ...(mapping ? { signalRepository: { lidMapping: mapping } } : {}),
            end() { socket.ended = true },
            async sendMessage(jid, message, opts) {
                sent.push({ jid, message, quote: opts?.quoted })
                return { key: { remoteJid: jid, fromMe: true, id: `out-${sent.length}` },
                    message: message.image ? { imageMessage: { caption: message.caption, mimetype: message.mimetype } }
                        : { conversation: message.text } }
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
    }, async (raw, mode) => {
        downloads.push({ raw, mode })
        return mode === 'buffer' ? Buffer.from('fixture') : Readable.from(['fixture'])
    })
    const app = new Yabai({ transport: adapter }).prism().usePrefix('!')
    return { adapter, app, sockets, sent, ops, downloads, setRole: value => { role = value }, failMutation: () => { operationStatus = '403' }, get removed() { return removed }, get saves() { return saves } }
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
        assert.equal(f.app.transportStatus.state, 'reconnecting')
        for (let i = 0; i < 100 && f.sockets.length === 1; i++) await delay(20)
        const next = f.sockets[1]
        assert.ok(next, 'Baileys should reconnect after a transient close')
        next.ev.emit('connection.update', { connection: 'open' })
        assert.equal(f.app.transportStatus.state, 'ready')
        await receive(first, msg('stale', '!admin', group))
        await receive(next, msg('after', '!admin', group))
        assert.equal(f.sent.length, 1)
        next.ev.emit('connection.update', { connection: 'close', lastDisconnect: { error: { output: { statusCode: DisconnectReason.loggedOut } } } })
        await tick()
        assert.equal(f.removed, 1)
        assert.deepEqual(f.app.transportStatus, { state: 'failed', code: 'AUTHENTICATION' })
        await assert.rejects(f.adapter.sendText({ chatId: alice.phone, text: 'offline' }), /not connected/)
    } finally { await f.app.stop() }
})

test('startup rejects a missing native identity and shuts down an unopened socket on timeout', async () => {
    const wrong = fixture()
    const opening = wrong.app.run()
    const rejected = assert.rejects(opening, /valid authenticated identity/)
    await tick()
    wrong.sockets[0].user = undefined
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

test('normalized Baileys transfers ordinary media and maps mutations to the original native key', async () => {
    const f = fixture(), seen = [], errors = []
    let original
    f.app.register(new Command().name('media').requires('basic').action(async ctx => {
        original = ctx
        seen.push(ctx.media.kind, ctx.media.mimetype, String(await ctx.download()), await text(await ctx.download('stream')))
        const sent = await ctx.reply({ image: Buffer.from('preview'), caption: 'Preview', mimetype: 'image/png' })
        seen.push(sent.media.kind, String(await sent.download()))
        await ctx.react('👍')
        await ctx.pin(86400)
        await ctx.unpin()
        await sent.edit('edited')
        await ctx.resend({}, { to: '200@s.whatsapp.net' })
        await ctx.delete()
    }).onError((_, error) => { errors.push(error) }))
    const socket = await start(f)
    const incoming = { ...msg('photo', ''), message: { imageMessage: { caption: '!media', mimetype: 'image/png' } } }
    try {
        await receive(socket, { ...msg('view-once', ''), message: { viewOnceMessageV2: { message: incoming.message } } })
        assert.equal(f.sent.length, 0)
        await receive(socket, incoming)
        assert.deepEqual(errors, [])
        assert.deepEqual(seen, ['image', 'image/png', 'fixture', 'fixture', 'image', 'fixture'])
        assert.deepEqual(f.downloads.map(({ raw, mode }) => [raw.key.id, mode]), [['photo', 'buffer'], ['photo', 'stream'], ['out-1', 'buffer']])
        assert.equal(f.sent[0].quote, incoming)
        assert.deepEqual(f.sent[1].message.react, { key: incoming.key, text: '👍' })
        assert.equal(f.sent[2].message.pin, incoming.key)
        assert.equal(f.sent[3].message.pin, incoming.key)
        assert.equal(f.sent[4].message.edit.id, 'out-1')
        assert.equal(f.sent[5].message.forward, incoming)
        assert.equal(f.sent[5].jid, '200@s.whatsapp.net')
        assert.equal(f.sent[6].message.delete, incoming.key)
        await assert.rejects(f.adapter.downloadMedia({
            chatId: alice.phone, messageId: 'photo', media: { ...original.media, id: 'invalid' }, mode: 'buffer',
        }), /no longer available/)
        await assert.rejects(f.adapter.mutateMessage({
            chatId: alice.phone, messageId: 'photo', fromMe: true, kind: 'edit', text: 'invalid',
        }), /no longer matches/)
    } finally { await f.app.stop() }
    await start(f)
    try { await assert.rejects(original.download(), /changed|no longer available/) }
    finally { await f.app.stop() }
})

test('normalized startup rejects terminal disconnects with their status instead of waiting for timeout', async () => {
    for (const code of [401, 403, 411, 440]) {
        const f = fixture()
        const opening = f.app.run()
        const rejected = assert.rejects(opening, new RegExp(`status ${code}`))
        await tick()
        f.sockets[0].ev.emit('connection.update', { connection: 'close', lastDisconnect: { error: { output: { statusCode: code } } } })
        await rejected
        assert.equal(f.removed, code === 401 ? 1 : 0)
        await f.app.stop()
    }
})


test('account identity is discovered on startup, normalized and cleared on stop', async () => {
    const f = fixture()
    assert.throws(() => f.adapter.identity, /not available/)
    await start(f)
    try { assert.deepEqual(f.adapter.identity, bot) }
    finally { await f.app.stop() }
    assert.throws(() => f.adapter.identity, /not available/)
    await start(f)
    try { assert.deepEqual(f.adapter.identity, bot) }
    finally { await f.app.stop() }
})

test('reconnect cannot silently switch the authenticated account', async () => {
    const f = fixture()
    const first = await start(f)
    try {
        first.ev.emit('connection.update', { connection: 'close' })
        for (let i = 0; i < 100 && f.sockets.length === 1; i++) await delay(20)
        const next = f.sockets[1]
        assert.ok(next)
        next.user = { id: '800@s.whatsapp.net', lid: '8@lid' }
        next.ev.emit('connection.update', { connection: 'open' })
        await tick()
        assert.equal(next.ended, true)
        assert.deepEqual(f.adapter.identity, bot)
        await assert.rejects(f.adapter.sendText({ chatId: alice.phone, text: 'offline' }), /not connected/)
    } finally { await f.app.stop() }
})


test('inbound native sender aliases are enriched without rewriting the original group message key', async () => {
    const f = fixture({ mapping: { async getLIDForPN(id) { return id === alice.phone ? alice.id : undefined } } })
    const seen = []
    f.app.command('identity', c => c.action(({ sender }) => {
        seen.push([sender.id, sender.jid, sender.lid, sender.pn])
    }))
    const socket = await start(f)
    try {
        const incoming = msg('missing-alias', '!identity', group)
        incoming.key.participant = alice.phone
        delete incoming.key.participantAlt
        await receive(socket, incoming)
        assert.deepEqual(seen, [[alice.id, alice.phone, alice.id, '100']])
        await f.adapter.mutateMessage({ chatId: group, messageId: 'missing-alias', participantId: alice.id, fromMe: false, kind: 'reaction', text: '👍' })
        assert.deepEqual(f.sent.at(-1).message.react.key, incoming.key)
    } finally { await f.app.stop() }
})


test('uncached embedded quotes are exposed through the public Yabai command context', async () => {
    const f = fixture(), seen = []
    f.app.command('inspect', c => c.action(async ({ quoted }) => {
        seen.push(quoted.sender.id, quoted.sender.jid, quoted.text, quoted.media?.kind,
            quoted.quoted, quoted.isDownloadable(), String(await quoted.download()))
        return 'inspected'
    }))
    const socket = await start(f)
    try {
        const incoming = msg('inspect', '')
        incoming.message = { extendedTextMessage: { text: '!inspect', contextInfo: {
            stanzaId: 'old-photo', participant: alice.id,
            quotedMessage: { imageMessage: { caption: 'old caption', mimetype: 'image/png', directPath: '/v/old.enc' } },
        } } }
        await receive(socket, incoming)
        assert.deepEqual(seen, [alice.id, alice.phone, 'old caption', 'image', null, true, 'fixture'])
        assert.equal(f.sent[0].quote, incoming)
        assert.equal(f.downloads[0].raw.key.id, 'old-photo')
    } finally { await f.app.stop() }
})


test('Baileys defaults to a silent native logger and accepts an explicit logger', async () => {
    const quiet = fixture()
    const first = await start(quiet)
    try { assert.equal(first.logger.level, 'silent') } finally { await quiet.app.stop() }
    const logger = { level: 'debug', child() { return this }, trace() {}, debug() {}, info() {}, warn() {}, error() {}, fatal() {} }
    const custom = fixture({ logger })
    const second = await start(custom)
    try { assert.equal(second.logger, logger) } finally { await custom.app.stop() }
})
