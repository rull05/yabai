import { fixtureTransport } from './helpers/transport.mjs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'
import { Command, Yabai, t } from '../dist/index.js'

function fixture(mode, send) {
    const app = new Yabai({ transport: fixtureTransport({ async disconnect() {} }) })
        .useExecutionMode(mode).useContextMode('prism').usePrefix('!').scheduler({ limit: 1 })
    let seq = 0
    const group = '123@g.us', owner = '42@s.whatsapp.net'
    const dispatch = (text, sender = owner, id = String(++seq), chat = group) =>
        app.handle({ key: { remoteJid: chat, participant: sender, id }, message: { conversation: text } },
            { user: { id: '9@s.whatsapp.net' }, sendMessage: send })
    return { app, dispatch }
}
for (const mode of ['dynamic', 'compiled']) {
    test(mode + ': unmatched group replies bypass admission and cannot cross identities or steps', async () => {
        const answers = []
        const { app, dispatch } = fixture(mode)
        app.register(new Command().name('join').requires('basic').action(async ({ conversation }) => {
            answers.push(await conversation.waitFor({ filter: text => text === 'yes', timeout: 1000 }))
            answers.push(await conversation.waitFor({ timeout: 1000 }))
        }))
        const command = dispatch('!join')
        await tick()
        assert.equal(app.getConversationStats().waiters, 1)
        await dispatch('yes', '12@s.whatsapp.net')
        await dispatch('yes', null)
        await dispatch('yes', undefined, 'other', '456@g.us')
        await dispatch('no')
        assert.deepEqual(answers, [])
        await dispatch('yes', undefined, 'accepted')
        await tick()
        await dispatch('yes', undefined, 'accepted')
        await dispatch('done')
        await command
        assert.deepEqual(answers, ['yes', 'done'])
        assert.deepEqual(app.getConversationStats(), { sessions: 0, waiters: 0 })
    })
}
test('register before prompt; schema decode and live authorization precede continuation', async () => {
    let dispatch, permitted = true
    const fixtureResult = fixture('compiled', async (jid, content) => {
        permitted = false
        await dispatch('42')
        return { key: { remoteJid: jid, fromMe: true }, message: { conversation: content.text } }
    })
    dispatch = fixtureResult.dispatch
    let error
    fixtureResult.app.register(new Command().name('age').requires('basic').action(async ({ conversation }) => {
        try { await conversation.ask('Age?', t.int().required(), { authorize: () => permitted, timeout: 500 }) }
        catch (e) { error = e }
    }))
    await dispatch('!age')
    assert.match(error.message, /denied/)
    assert.equal(fixtureResult.app.getConversationStats().sessions, 0)
})
test('prompt failure, timeout, explicit cancellation and shutdown remove waiters', async () => {
    const { app, dispatch } = fixture('dynamic', async () => { throw Error('prompt failed') })
    const errors = []
    app.register(new Command().name('start').requires('basic').action(async ({ conversation }) => {
        try { await conversation.ask('?', t.string(), { timeout: 100 }) } catch (e) { errors.push(e.message) }
        try { await conversation.waitFor({ timeout: 5 }) } catch (e) { errors.push(e.message) }
        const wait = conversation.waitFor()
        conversation.cancel()
        try { await wait } catch (e) { errors.push(e.message) }
    }))
    await dispatch('!start')
    assert.deepEqual(errors, ['prompt failed', 'Conversation timed out', 'Conversation cancelled'])
    app.register(new Command().name('stop').requires('basic').action(async ({ conversation }) => {
        await assert.rejects(conversation.waitFor(), /cancelled/)
    }))
    const stopped = dispatch('!stop')
    await tick()
    await app.stop()
    await stopped
    assert.equal(app.getConversationStats().sessions, 0)
})

test('validation rejects invalid answers, including during a competing command from the same owner', async () => {
    const { app, dispatch } = fixture('compiled', async (jid, value) => ({
        key: { remoteJid: jid, fromMe: true }, message: { conversation: value.text },
    }))
    const errors = [], answers = []
    app.scheduler({ limit: 2 })
    app.register(new Command().name('age').requires('basic').action(async ({ conversation }) => {
        try {
            answers.push(await conversation.ask('Age?', t.int().min(1).required(), { filter: text => !text.startsWith('!') }))
        } catch (error) { errors.push(error.message) }
    }))
    const first = dispatch('!age')
    await tick()
    await dispatch('!age')
    assert.match(errors[0], /already active/)
    const other = dispatch('!age', '12@s.whatsapp.net')
    await tick()
    await dispatch('42', '12@s.whatsapp.net')
    await dispatch('not a number')
    await Promise.all([first, other])
    assert.deepEqual(answers, [42])
    assert.equal(errors.length, 2)
    assert.equal(app.getConversationStats().sessions, 0)
})

test('shutdown rejects the step but drains an already running policy before disconnect', async () => {
    const { app, dispatch } = fixture('compiled')
    let release, checking, finished = false
    const entered = new Promise(resolve => { checking = resolve })
    const gate = new Promise(resolve => { release = resolve })
    app.register(new Command().name('protected').requires('basic').action(async ({ conversation }) => {
        await assert.rejects(conversation.waitFor({ authorize: async () => {
            checking()
            await gate
            return true
        } }), /cancelled/)
        finished = true
    }))
    const command = dispatch('!protected')
    await tick()
    await dispatch('yes')
    await entered
    const stopped = app.stop()
    await tick()
    assert.equal(app.getSchedulerStats().active, 1)
    assert.equal(finished, false)
    release()
    await Promise.all([command, stopped])
    assert.equal(finished, true)
    assert.deepEqual(app.getConversationStats(), { sessions: 0, waiters: 0 })
})
