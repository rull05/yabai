import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Command, Yabai, YabaiMessage } from 'yabai/core'

const logger = { level: 'silent', child() { return this }, trace() {}, debug() {}, info() {}, warn() {}, error() {} }
const alice = { id: '1@lid', phone: '100@s.whatsapp.net' }
const bot = { id: '9@lid', phone: '900@s.whatsapp.net' }
const group = '123@g.us'
function fixture() {
    let ingress, sequence = 0, fetches = 0
    const sent = [], media = [], mutations = [], failures = []
    const app = new Yabai({ transport: {
        name: 'binding-test', identity: bot,
        async start(value) { ingress = value }, async stop() {},
        async sendText(request) { sent.push(request); return { id: `out-${++sequence}` } },
        async sendMedia(request) { media.push(request); return { id: `out-${++sequence}` } },
        async mutateMessage(request) { mutations.push(request); return { id: `out-${++sequence}` } },
        async groupMetadata() { fetches++; return { id: group, subject: 'Test', participants: [{ ...alice, role: 'member' }, { ...bot, role: 'admin' }] } },
    } }).usePrefix('!').useLogger({ ...logger, error({ err }) { failures.push(err) } })
    return { app, sent, media, mutations, failures, get fetches() { return fetches }, receive(text, id, chatId = alice.id) { return ingress.receive({ id, chatId, sender: alice, text }) } }
}

for (const execution of ['dynamic', 'compiled']) {
    test(`${execution}: destructured reply and sent-message edit retain their receivers`, async t => {
        const f = fixture()
        t.after(() => f.app.stop())
        f.app.useExecutionMode(execution).prism().command('ping', c => c.action(async ({ reply }) => {
            const { edit } = await reply('Pong!')
            await edit('Pong! 1.00 ms')
        }))
        await f.app.run()
        await f.receive('!ping', 'ping-1')
        assert.deepEqual(f.failures, [])
        assert.deepEqual(f.sent, [{ chatId: alice.id, text: 'Pong!', quoteId: 'ping-1' }])
        assert.equal(f.mutations.length, 1)
        assert.equal(f.mutations[0].kind, 'edit')
        assert.equal(f.mutations[0].messageId, 'out-1')
        assert.equal(f.mutations[0].text, 'Pong! 1.00 ms')
    })

    test(`${execution}: concurrent redirects retain their own incoming message targets`, async t => {
        const f = fixture(), bindings = []
        t.after(() => f.app.stop())
        const target = new Command().name('target').action(async ctx => {
            bindings.push(ctx.reply)
            await ctx.reply(ctx.query)
        })
        const source = new Command().name('source').action(async ({ reply, redirect, query }) => {
            bindings.push(reply)
            await redirect(target, { query })
            await reply(`source ${query}`)
        })
        f.app.useExecutionMode(execution).prism().register(source).register(target)
        await f.app.run()
        await Promise.all([f.receive('!source alpha', 'a'), f.receive('!source beta', 'b')])
        assert.deepEqual(f.failures, [])
        assert.equal(new Set(bindings).size, 4)
        assert.deepEqual(f.sent.map(({ text, quoteId }) => [text, quoteId]).sort(), [['alpha', 'a'], ['beta', 'b'], ['source alpha', 'a'], ['source beta', 'b']])
    })
}

test('message operations are lazy, stable and not copied into ordinary or deferred clones', async () => {
    const f = fixture(), calls = []
    const raw = (id, chat = alice.id) => ({ key: { id, remoteJid: chat, participant: alice.id, fromMe: false }, message: { conversation: 'hello' } })
    const conn = { logger, user: bot, async sendMessage(jid, content, options) {
        calls.push([jid, content, options])
        return { key: { id: `out-${calls.length}`, remoteJid: jid, fromMe: true }, message: { conversation: content.text } }
    } }
    const first = YabaiMessage.create(f.app, raw('a'), conn)
    const reply = first.reply
    assert.equal(reply, first.reply)
    assert.equal(Object.hasOwn(first, 'reply'), false)
    assert.equal(Object.keys(first).includes('reply'), false)
    const second = first.clone({ webMessage: raw('b') })
    assert.notEqual(second.reply, reply)
    await second.reply('second')
    await reply('first')
    assert.deepEqual(calls.map(call => call[2].quoted.key.id), ['b', 'a'])
    const deferred = YabaiMessage.createDeferred(f.app, raw('g', group), conn, async () => { throw Error('must not hydrate') })
    const deferredReply = deferred.reply
    const cloned = deferred.clone({ webMessage: raw('g2', group) })
    assert.notEqual(cloned.reply, deferredReply)
    await cloned.reply('group')
    assert.equal(calls.at(-1)[2].quoted.key.id, 'g2')
    assert.equal(f.fetches, 0)
})

test('send does not mutate frozen or shared text and caption payloads', async t => {
    const f = fixture()
    t.after(() => f.app.stop())
    const payload = Object.freeze({ text: 'hello @12345' })
    const caption = Object.freeze({ image: Buffer.from('fixture'), caption: 'photo @23456' })
    const explicit = Object.freeze({ text: 'explicit @99999', mentions: Object.freeze(['34567@s.whatsapp.net']) })
    f.app.command('send', c => c.action(async ({ send }) => {
        await send(payload)
        await send(caption)
        await send(explicit)
        await send(payload)
    }))
    await f.app.run()
    await f.receive('!send', 'frozen')
    assert.deepEqual(f.failures, [])
    assert.deepEqual(payload, { text: 'hello @12345' })
    assert.equal(f.sent[0].text, payload.text)
    assert.deepEqual(f.sent[0].mentions, ['12345@s.whatsapp.net'])
    assert.deepEqual(f.sent[1].mentions, ['34567@s.whatsapp.net'])
    assert.deepEqual(f.sent[2].mentions, ['12345@s.whatsapp.net'])
    assert.equal(Object.hasOwn(caption, 'mentions'), false)
    assert.deepEqual(f.media[0].mentions, ['23456@s.whatsapp.net'])
    assert.equal(f.media[0].caption, caption.caption)
})


test('destructured mutation operations target the correct message and support prototype instrumentation', async t => {
    const f = fixture(), original = YabaiMessage.prototype.send
    let calls = 0
    YabaiMessage.prototype.send = function (...args) { calls++; return original.apply(this, args) }
    t.after(async () => { YabaiMessage.prototype.send = original; await f.app.stop() })
    f.app.command('mutate', c => c.action(async ({ reply, react, unreact, pin, unpin }) => {
        const sent = await reply('test')
        const { delete: remove, edit } = sent
        await edit('updated')
        await react('👍')
        await unreact()
        await pin(86400)
        await unpin()
        await remove()
    }))
    await f.app.run()
    await f.receive('!mutate', 'incoming')
    assert.deepEqual(f.failures, [])
    assert.equal(calls, 7)
    assert.deepEqual(f.mutations.map(({ kind, messageId }) => [kind, messageId]), [
        ['edit', 'out-1'], ['reaction', 'incoming'], ['reaction', 'incoming'],
        ['pin', 'incoming'], ['unpin', 'incoming'], ['delete', 'out-1'],
    ])
    assert.equal(f.mutations[1].text, '👍')
    assert.equal(f.mutations[2].text, '')
})
