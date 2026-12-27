import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'
import { test } from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'
import { createTransport } from '../dist/baileys/normalized.js'

const group = '123@g.us', otherGroup = '456@g.us'
const alice = { id: '1@lid', phone: '100@s.whatsapp.net' }
const bob = { id: '2@lid', phone: '200@s.whatsapp.net' }
const bot = { id: '9@lid', phone: '900@s.whatsapp.net' }
function fixture({ mapping, download, participants } = {}) {
    const sockets = [], batches = [], sent = []
    const auth = { state: { creds: {}, keys: {} }, async saveCreds() {} }
    const transport = createTransport({ auth, startupTimeout: 1500 }, ({ logger }) => {
        const socket = { ev: new EventEmitter(), ws: new EventEmitter(), logger,
            user: { id: bot.phone, lid: bot.id }, signalRepository: { lidMapping: mapping }, end() {},
            async groupMetadata(id) { return { id, subject: 'Group', participants: participants ?? [] } },
            async sendMessage(chatId, content) {
                sent.push(content)
                return { key: { id: 'sent-' + sent.length, remoteJid: chatId, fromMe: true }, message: { conversation: content.text } }
            },
        }
        sockets.push(socket)
        return socket
    }, download ?? (async () => Buffer.from('asset')))
    const ingress = { async receive() {}, async receiveBatch(batch) { batches.push(...batch) }, reaction() {}, invalidateGroup() {}, membership() {} }
    return { transport, sockets, batches, sent, async start() {
        const opening = transport.start(ingress)
        await tick()
        const socket = sockets.at(-1)
        socket.ev.emit('connection.update', { connection: 'open' })
        await opening
        return socket
    } }
}
const message = (id, body, chat = group, participant = alice) => ({ key: { id, remoteJid: chat, participant: participant.id, participantAlt: participant.phone }, message: body })
const deliver = (socket, ...messages) => socket.ev.listeners('messages.upsert')[0]({ type: 'notify', messages })
const quote = (stanzaId, overrides = {}) => ({ stanzaId, participant: alice.id, quotedMessage: { conversation: 'untrusted embedded text' }, ...overrides })

test('cached quotes take precedence, cache misses fall back, and conflicting claims are rejected', async t => {
    const f = fixture()
    t.after(() => f.transport.stop())
    const socket = await f.start()
    await deliver(socket, message('original', { conversation: 'real original' }),
        message('good', { extendedTextMessage: { text: 'reply', contextInfo: quote('original') } }),
        message('wrong-user', { extendedTextMessage: { text: 'reply', contextInfo: quote('original', { participant: bob.id }) } }),
        message('wrong-chat', { extendedTextMessage: { text: 'reply', contextInfo: quote('original', { remoteJid: otherGroup }) } }),
        message('other-chat', { extendedTextMessage: { text: 'reply', contextInfo: quote('original') } }, otherGroup),
        message('missing', { extendedTextMessage: { text: 'reply', contextInfo: quote('missing-original') } }),
        message('self', { extendedTextMessage: { text: 'reply', contextInfo: quote('self') } }))
    assert.equal(f.batches.length, 7)
    assert.deepEqual(f.batches[1].quoted, { id: 'original', sender: alice, fromMe: false, text: 'real original' })
    for (const index of [2, 3, 6]) assert.equal(f.batches[index].quoted, undefined)
    // Same ID in a different chat does not leak the cached original.
    assert.equal(f.batches[4].quoted.text, 'untrusted embedded text')
    assert.deepEqual(f.batches[5].quoted, { id: 'missing-original', sender: { id: alice.id }, fromMe: false, text: 'untrusted embedded text' })
})

test('ordinary media quotes preserve the cached reference, caption mentions and push name', async t => {
    const f = fixture()
    t.after(() => f.transport.stop())
    const socket = await f.start()
    const original = { ...message('photo', { imageMessage: { caption: 'original photo', mimetype: 'image/png', contextInfo: { mentionedJid: [bob.phone] } } }), pushName: 'Alice' }
    await deliver(socket, original, message('reply', { extendedTextMessage: { text: 'reply', contextInfo: quote('photo') } }))
    assert.deepEqual(f.batches[0].mentions, [bob.phone])
    assert.equal(f.batches[0].pushName, 'Alice')
    const snapshot = f.batches[1].quoted
    assert.equal(snapshot.text, 'original photo')
    assert.deepEqual(snapshot.media, f.batches[0].media)
    assert.equal(String(await f.transport.downloadMedia({ chatId: group, messageId: snapshot.id, media: snapshot.media, mode: 'buffer' })), 'asset')
    // Mutations use the original native key rather than the embedded quote.
    await f.transport.mutateMessage({ chatId: group, messageId: snapshot.id, participantId: alice.id, fromMe: false, kind: 'reaction', text: 'ok' })
    assert.deepEqual(f.sent.at(-1).react.key, original.key)
    await f.transport.stop()
    const next = await f.start()
    await deliver(next, message('late', { extendedTextMessage: { text: 'reply', contextInfo: quote('photo') } }))
    assert.equal(f.batches.at(-1).quoted.text, 'untrusted embedded text')
    assert.equal(f.batches.at(-1).quoted.media, undefined)
    await assert.rejects(f.transport.downloadMedia({ chatId: group, messageId: snapshot.id, media: snapshot.media, mode: 'buffer' }), /no longer available/)
})

test('unsupported view-once originals do not create quoted media references', async t => {
    const f = fixture()
    t.after(() => f.transport.stop())
    const socket = await f.start()
    await deliver(socket, message('private-photo', { viewOnceMessageV2: { message: { imageMessage: { caption: 'private', mimetype: 'image/png' } } } }),
        message('flagged-photo', { imageMessage: { viewOnce: true, caption: 'private', mimetype: 'image/png' } }),
        message('reply-one', { extendedTextMessage: { text: 'reply', contextInfo: quote('private-photo') } }),
        message('reply-two', { extendedTextMessage: { text: 'reply', contextInfo: quote('flagged-photo') } }))
    assert.deepEqual(f.batches.map(value => value.id), ['reply-one', 'reply-two'])
    assert.ok(f.batches.every(value => value.quoted === undefined))
})

test('sent ordinary text can be quoted without trusting the embedded author or text', async t => {
    const f = fixture()
    t.after(() => f.transport.stop())
    const socket = await f.start()
    const receipt = await f.transport.sendText({ chatId: group, text: 'sent by bot' })
    await deliver(socket, message('reply', { extendedTextMessage: { text: 'reply', contextInfo: quote(receipt.id, { participant: bot.id }) } }))
    assert.deepEqual(f.batches[0].quoted, { id: receipt.id, sender: bot, fromMe: true, text: 'sent by bot' })
})

test('metadata enriches PN and LID aliases while preserving roles and unknown mappings', async t => {
    const f = fixture({ participants: [{ id: alice.phone, admin: 'admin' }, { id: bob.id }, { id: '3@lid', admin: 'superadmin' }],
        mapping: { async getLIDForPN(id) { return id === alice.phone ? alice.id : undefined }, async getPNForLID(id) { return id === bob.id ? bob.phone : undefined } } })
    t.after(() => f.transport.stop())
    await f.start()
    assert.deepEqual((await f.transport.groupMetadata(group)).participants, [{ ...alice, role: 'admin' }, { ...bob, role: 'member' }, { id: '3@lid', role: 'superadmin' }])
})

test('group alias resolution cannot publish metadata after the connection stops', async t => {
    let complete
    const f = fixture({ participants: [{ id: alice.phone }], mapping: { getLIDForPN() { return new Promise(resolve => { complete = resolve }) } } })
    t.after(() => f.transport.stop())
    await f.start()
    const pending = f.transport.groupMetadata(group)
    const rejected = assert.rejects(pending, error => error.code === 'NOT_READY')
    await tick()
    assert.ok(complete)
    await f.transport.stop()
    complete(alice.id)
    await rejected
})

test('a media stream finishing after stop is destroyed and rejected', async t => {
    let complete
    const f = fixture({ download: () => new Promise(resolve => { complete = resolve }) })
    t.after(() => f.transport.stop())
    const socket = await f.start()
    await deliver(socket, message('photo', { imageMessage: { caption: 'photo', mimetype: 'image/png' } }))
    const pending = f.transport.downloadMedia({ chatId: group, messageId: 'photo', media: f.batches[0].media, mode: 'stream' })
    const rejected = assert.rejects(pending, error => error.code === 'NOT_READY')
    await f.transport.stop()
    const stream = Readable.from(['late'])
    complete(stream)
    await rejected
    assert.equal(stream.destroyed, true)
})

const reply = (id, context, chat = group, participant = alice) => message(id, { extendedTextMessage: { text: 'reply', contextInfo: context } }, chat, participant)
const photoBody = { imageMessage: { caption: 'embedded photo', mimetype: 'image/png', directPath: '/v/photo.enc?token=test' } }

test('uncached private quotes resolve peer and bot aliases, but reject another author', async t => {
    const f = fixture({ mapping: { async getLIDForPN(id) { return id === alice.phone ? alice.id : undefined }, async getPNForLID(id) { return id === alice.id ? alice.phone : undefined } } })
    t.after(() => f.transport.stop())
    const socket = await f.start()
    const privateReply = (id, context) => ({ key: { id, remoteJid: alice.id, remoteJidAlt: alice.phone }, message: { extendedTextMessage: { text: 'reply', contextInfo: context } } })
    await deliver(socket,
        privateReply('peer', quote('old-peer', { participant: alice.phone })),
        privateReply('bot', quote('old-bot', { participant: bot.phone })),
        privateReply('other', quote('old-other', { participant: bob.id })),
        privateReply('missing-author', quote('old-unknown', { participant: undefined })))
    assert.deepEqual(f.batches[0].quoted, { id: 'old-peer', sender: alice, fromMe: false, text: 'untrusted embedded text' })
    assert.deepEqual(f.batches[1].quoted, { id: 'old-bot', sender: bot, fromMe: true, text: 'untrusted embedded text' })
    assert.equal(f.batches[2].quoted, undefined)
    assert.equal(f.batches[3].quoted, undefined)
})

test('embedded ordinary media is downloadable, isolated from native operations and cleared on reconnect', async t => {
    const downloads = []
    const f = fixture({ download: async (...args) => { downloads.push(args); return Buffer.from('photo') } })
    t.after(() => f.transport.stop())
    const socket = await f.start()
    await deliver(socket, reply('reply', quote('old-photo', { quotedMessage: photoBody })))
    const snapshot = f.batches[0].quoted
    assert.equal(snapshot.text, 'embedded photo')
    assert.equal(snapshot.media.kind, 'image')
    const request = { chatId: group, messageId: snapshot.id, media: snapshot.media, mode: 'buffer' }
    assert.equal(String(await f.transport.downloadMedia(request)), 'photo')
    assert.equal(downloads[0][0].message, photoBody)
    assert.equal(downloads[0][3], undefined) // no reupload on a synthetic key
    await assert.rejects(f.transport.downloadMedia({ ...request, chatId: otherGroup }), /no longer available/)
    await assert.rejects(f.transport.downloadMedia({ ...request, messageId: 'different' }), /no longer available/)
    const target = { chatId: group, messageId: snapshot.id, participantId: alice.id, fromMe: false }
    await assert.rejects(f.transport.mutateMessage({ ...target, kind: 'reaction', text: 'ok' }), /no longer available/)
    await assert.rejects(f.transport.forwardMessage({ source: target, chatId: group }), /no longer available/)
    await assert.rejects(f.transport.sendText({ chatId: group, quoteId: snapshot.id, text: 'reply' }), /no longer available/)
    await deliver(socket, reply('second', quote('old-photo', { quotedMessage: { imageMessage: { ...photoBody.imageMessage, caption: 'different' } } })))
    assert.notEqual(f.batches.at(-1).quoted.media.id, snapshot.media.id)
    assert.equal(String(await f.transport.downloadMedia(request)), 'photo')
    assert.equal(downloads.at(-1)[0].message.imageMessage.caption, 'embedded photo')
    await f.transport.stop()
    await f.start()
    await assert.rejects(f.transport.downloadMedia(request), /no longer available/)
})

test('embedded quotes never unwrap protected content or expose unsafe media URLs', async t => {
    const f = fixture()
    t.after(() => f.transport.stop())
    const socket = await f.start()
    const cases = [
        { viewOnceMessageV2: { message: photoBody } },
        { imageMessage: { ...photoBody.imageMessage, viewOnce: true } },
        { ephemeralMessage: { message: { conversation: 'hidden' } } },
        { protocolMessage: {} },
        { imageMessage: { ...photoBody.imageMessage, url: 'http://127.0.0.1/private' } },
        { imageMessage: { ...photoBody.imageMessage, directPath: '//example.org/file' } },
        { documentWithCaptionMessage: { message: { documentMessage: { directPath: '/file' }, viewOnceMessage: { message: photoBody } } } },
    ]
    await deliver(socket, ...cases.map((body, i) => reply('unsafe-' + i, quote('old-' + i, { quotedMessage: body }))),
        reply('bad-id', quote('bad\x00id')),
        reply('cross-chat', quote('old-other', { remoteJid: otherGroup })))
    for (const result of f.batches) assert.equal(result.quoted?.media, undefined)
    for (const i of [0, 1, 2, 3, 6, 7, 8]) assert.equal(f.batches[i].quoted, undefined)
})

test('an observed original replaces fallback content and invalidates its synthetic media handle', async t => {
    const f = fixture()
    t.after(() => f.transport.stop())
    const socket = await f.start()
    await deliver(socket, reply('early', quote('original', { quotedMessage: photoBody })))
    const old = f.batches[0].quoted
    await deliver(socket, message('original', { conversation: 'observed original' }), reply('later', quote('original', { quotedMessage: photoBody })))
    assert.equal(f.batches.at(-1).quoted.text, 'observed original')
    assert.equal(f.batches.at(-1).quoted.media, undefined)
    await assert.rejects(f.transport.downloadMedia({ chatId: group, messageId: old.id, media: old.media, mode: 'buffer' }), /no longer available/)
})
