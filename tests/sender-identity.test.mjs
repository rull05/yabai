import assert from 'node:assert/strict'
import { test } from 'node:test'
import { PrivateSender, Yabai, t } from 'yabai'
import { MemoryAdapter } from '@yabaijs/memory-adapter'

const fields = sender => ({ id: sender.id, jid: sender.jid, lid: sender.lid, pn: sender.pn })
const both = { id: '12345@lid', jid: '628123@s.whatsapp.net', lid: '12345@lid', pn: '628123' }
const lidOnly = { id: '12345@lid', jid: undefined, lid: '12345@lid', pn: undefined }
const jidOnly = { id: '628123@s.whatsapp.net', jid: '628123@s.whatsapp.net', lid: undefined, pn: '628123' }
const bot = { id: '9@lid', phone: '999@s.whatsapp.net' }
const user = { id: both.lid, phone: both.jid }
const group = '123@g.us'

test('sender fields classify normalized addresses regardless of input order', () => {
    for (const [entry, expected] of [
        [{ id: both.lid, pn: both.jid }, both],
        [{ id: both.jid, pn: both.lid }, both],
        [{ id: both.lid }, lidOnly],
        [{ id: both.jid }, jidOnly],
        [{ id: '628123:4@c.us', pn: '12345:2@lid' }, both],
    ]) {
        const sender = new PrivateSender(entry, { key: {} })
        assert.deepEqual(fields(sender), expected)
        assert.equal(sender.id, sender.lid ?? sender.jid)
    }
    assert.throws(() => new PrivateSender({ id: both.jid, pn: '628456@s.whatsapp.net' }, { key: {} }), /Conflicting/)
    assert.throws(() => new PrivateSender({ id: both.lid, pn: '456@lid' }, { key: {} }), /Conflicting/)
    for (const id of ['', 'not-a-jid', '123@g.us']) {
        assert.throws(() => new PrivateSender({ id }, { key: {} }), /Missing valid/)
    }
})

for (const compiled of [false, true]) test(`sender identity survives routing, group metadata, mentions and quotes (${compiled ? 'compiled' : 'dynamic'})`, async () => {
    const adapter = new MemoryAdapter({ identity: bot })
    const seen = []
    const app = new Yabai({ transport: adapter }).usePrefix('!')
        .command('identity', c => c.action(ctx => {
            seen.push({ sender: fields(ctx.sender), mentions: ctx.mentions.map(fields), quoted: ctx.quoted && fields(ctx.quoted.sender),
                ...(ctx.chat.isGroup() ? { bot: fields(ctx.chat.bot), participant: fields(ctx.chat.findParticipant(both.lid)),
                    same: ctx.chat.findParticipant(both.lid) === ctx.chat.findParticipant(both.jid), role: ctx.sender.isAdmin(),
                    serialized: ctx.serialize().key.participant } : {}) })
        }))
    if (compiled) app.compile().prism()
    adapter.setGroup({ id: group, subject: 'test', participants: [{ ...bot, role: 'admin' }, { ...user, role: 'admin' }] })
    await app.run()
    try {
        await adapter.receive({ id: 'one', chatId: both.lid, sender: user, text: '!identity' })
        await adapter.receive({ id: 'two', chatId: both.jid, sender: user, text: '!identity' })
        await adapter.receive({ id: 'three', chatId: both.jid, sender: { id: both.jid }, text: '!identity' })
        await adapter.receive({ id: 'four', chatId: both.lid, sender: { id: both.lid }, text: '!identity' })
        await adapter.receive({ id: 'five', chatId: group, sender: { id: both.jid }, text: '!identity',
            mentions: [both.lid, both.jid], quoted: { id: 'q', sender: { id: both.lid }, text: 'quoted' } })
        assert.deepEqual(seen.slice(0, 4).map(x => x.sender), [both, both, jidOnly, lidOnly])
        assert.deepEqual(seen[4], { sender: both, mentions: [both, both], quoted: both, bot: { id: bot.id, jid: bot.phone, lid: bot.id, pn: '999' }, participant: both, same: true, role: true, serialized: both.jid })
        assert.equal(t.user().parse('@628123', { context: { mentions: [seen[4].sender] } }), seen[4].sender)
    } finally { await app.stop() }
})

for (const account of [{ id: bot.phone }, { id: bot.id }, bot]) test(`outgoing sender discovers available bot aliases: ${account.id}/${account.phone ?? 'none'}`, async () => {
    const adapter = new MemoryAdapter({ identity: account })
    let outgoing
    const app = new Yabai({ transport: adapter }).usePrefix('!')
        .command('ping', c => c.action(async ctx => { outgoing = fields((await ctx.reply('pong')).sender) }))
    await app.run()
    try {
        await adapter.receive({ id: 'ping', chatId: both.lid, sender: user, text: '!ping' })
        assert.deepEqual(outgoing, {
            id: account.id,
            jid: account.phone ?? (account.id.endsWith('@s.whatsapp.net') ? account.id : undefined),
            lid: account.id.endsWith('@lid') ? account.id : undefined,
            pn: account.phone || account.id.endsWith('@s.whatsapp.net') ? '999' : undefined,
        })
    } finally { await app.stop() }
})
