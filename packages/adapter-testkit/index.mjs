import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Command, Yabai, TransportUnsupportedError } from 'yabai'

const user = { id: '1@lid', phone: '100@s.whatsapp.net' }
const group = '123@g.us'
const message = (id, text, chatId = user.id) => ({ id, text, chatId, sender: user })

/**
 * Fixture: fresh adapter plus receive, receiveBatch and drainOutbox controls.
 * Controls inject normalized events and expose captured TransportText requests.
 * A fixture with setGroup also runs the group invalidation contract.
 */
export function testTransportConformance(name, fixture) {
    test(`${name}: round-trips text, quotes and mentions through reconnect`, async () => {
        const harness = fixture()
        const app = new Yabai({ transport: harness.adapter }).requireCapabilities(['text']).prism().compile().usePrefix('!')
            .register(new Command().name('ping').action('hello @100'))
        for (const id of ['first', 'after-restart']) {
            await app.run()
            assert.equal(app.transportStatus.state, 'ready')
            try {
                await harness.receive(message(id, '!ping'))
                const [delivery, ...extra] = harness.drainOutbox()
                assert.deepEqual(extra, [])
                assert.equal(delivery.text, 'hello @100')
                assert.equal(delivery.chatId, user.id)
                assert.equal(delivery.quoteId, id)
                assert.deepEqual(delivery.mentions, [user.phone])
                assert.equal(typeof delivery.id, 'string')
                assert.ok(delivery.id)
                await assert.rejects(harness.receive({ ...message('bad', '!ping'), chatId: '2@lid' }), /disagree/)
                assert.deepEqual(harness.drainOutbox(), [])
            } finally {
                await app.stop()
                assert.equal(app.transportStatus.state, 'stopped')
                await app.stop()
            }
        }
    })

    test(`${name}: batched replies reach a collector holding the only scheduler slot`, async () => {
        const harness = fixture(), seen = []
        const app = new Yabai({ transport: harness.adapter }).prism().usePrefix('!').scheduler({ limit: 1 })
            .register(new Command().name('ask').requires('basic').action(async ({ conversation }) => {
                seen.push(await conversation.waitFor({ filter: answer => answer === 'yes', timeout: 1000 }))
            }))
            .register(new Command().name('next').action(() => { seen.push('next') }))
        await app.run()
        try {
            await harness.receiveBatch([message('ask', '!ask'), message('next', '!next'), message('answer', 'yes')])
            assert.deepEqual(seen, ['yes', 'next'])
            assert.equal(app.getSchedulerStats().active, 0)
        } finally { await app.stop() }
    })

    test(`${name}: reactions match the collector's actor and target`, { timeout: 3000 }, async t => {
        const harness = fixture()
        if (!harness.reaction) { t.skip('fixture does not expose reaction injection'); return }
        const answers = []
        let ready
        const waiting = new Promise(resolve => { ready = resolve })
        const app = new Yabai({ transport: harness.adapter }).prism().usePrefix('!')
            .register(new Command().name('vote').requires('basic').action(async ({ conversation }) => {
                const answer = conversation.waitForReaction('poll', { timeout: 1000 })
                ready()
                answers.push(await answer)
            }))
        await app.run()
        try {
            const command = harness.receive(message('vote', '!vote', group))
            await waiting
            harness.reaction({ ...message('other-user', '👎', group), sender: { id: '2@lid' }, targetId: 'poll' })
            harness.reaction({ ...message('other-target', '👎', group), targetId: 'wrong' })
            harness.reaction({ ...message('removed', '', group), targetId: 'poll' })
            harness.reaction({ ...message('accepted', '👍', group), targetId: 'poll' })
            await command
            assert.deepEqual(answers, ['👍'])
        } finally { await app.stop() }
    })

    test(`${name}: unsupported media rejects without sending`, async t => {
        const harness = fixture()
        const app = new Yabai({ transport: harness.adapter }).prism().usePrefix('!')
        if (app.transportInfo.capabilities.includes('mediaSend')) { t.skip('adapter supports media send'); return }
        let rejected
        app.register(new Command().name('media').action(async ctx => {
            try { await ctx.send({ image: Buffer.from('image') }) } catch (error) { rejected = error }
        }))
        await app.run()
        try {
            await harness.receive(message('media', '!media'))
            assert.ok(rejected instanceof TransportUnsupportedError)
            assert.deepEqual(harness.drainOutbox(), [])
        } finally { await app.stop() }
    })

    test(`${name}: invalidation revokes cached group roles`, async t => {
        const harness = fixture()
        if (!harness.setGroup) { t.skip('fixture does not provide controlled group snapshots'); return }
        const snapshot = role => ({ id: group, subject: 'test', participants: [
            { ...harness.adapter.identity, role: 'admin' }, { ...user, role },
        ] })
        harness.setGroup(snapshot('admin'))
        const app = new Yabai({ transport: harness.adapter }).prism().usePrefix('!')
            .register(new Command().name('admin').guard(({ sender }) => sender.isAdmin()).action('allowed'))
        await app.run()
        try {
            await harness.receive(message('authorized', '!admin', group))
            assert.deepEqual(harness.drainOutbox().map(item => item.text), ['allowed'])
            harness.setGroup(snapshot('member'))
            await harness.receive(message('revoked', '!admin', group))
            assert.deepEqual(harness.drainOutbox(), [])
        } finally { await app.stop() }
    })
}
