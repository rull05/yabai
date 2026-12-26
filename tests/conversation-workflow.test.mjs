import { fixtureTransport } from './helpers/transport.mjs'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { isBuiltin } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'
import { Command, MemoryConversationStore, SqliteConversationStore, Yabai } from '../dist/index.js'
import { registration } from '../examples/conversation/registration.mjs'

const logger = { info() {}, warn() {}, error() {}, debug() {}, trace() {}, child() { return this } }
const owner = '42@s.whatsapp.net'
const step = { step: 'confirm', data: { name: 'Ada' } }

function fixture(disconnect = async () => {}, overrides = {}) {
    const app = new Yabai({ transport: fixtureTransport({ async connect() {}, disconnect }) })
        .useLogger(logger).usePrefix('!').prism()
    const replies = []
    const conn = {
        logger, user: { id: '9@s.whatsapp.net' },
        async sendMessage(remoteJid, { text }) {
            replies.push(text)
            return { key: { remoteJid, fromMe: true, id: 'prompt' }, message: { conversation: text } }
        },
        ...overrides,
    }
    const send = (text, id, key = {}) => app.handle({
        key: { remoteJid: owner, id, ...key }, message: { conversation: text },
    }, conn)
    return { app, send, replies }
}

test('registration resumes in a fresh app with a reopened database and a different execution engine',
    { skip: !isBuiltin('node:sqlite') }, async t => {
        const directory = await mkdtemp(join(tmpdir(), 'yabai-restart-'))
        const path = join(directory, 'registration.db')
        t.after(() => rm(directory, { recursive: true, force: true }))
        async function run(mode, messages) {
            const { app, send, replies } = fixture()
            const store = await SqliteConversationStore.open(path)
            try {
                app.useConversationStore(store, 'bot').useExecutionMode(mode).scheduler({ limit: 1 }).use(registration)
                await app.run()
                for (const [text, id] of messages) {
                    await send(text, id)
                    assert.equal(app.getSchedulerStats().active, 0)
                }
                return replies
            } finally {
                await app.stop()
                store.close()
            }
        }
        assert.deepEqual(await run('dynamic', [['!register', 'start'], ['!register Ada', 'name']]), [
            'What is your name? Send !register <name>.', 'How old are you? Send !register <age>.',
        ])
        assert.deepEqual(await run('compiled', [
            ['!register foo', 'invalid'], ['!register 23', 'age'], ['!register 23', 'age'], ['!register yes', 'finish'],
        ]), [
            'Send !register followed by an age from 1 to 120.',
            'Send !register yes to confirm or !register cancel to stop.',
            'Send !register yes or !register cancel.',
            'Welcome, Ada!',
        ])
        assert.deepEqual(await run('dynamic', [['!register', 'start'], ['!register', 'new'], ['!register cancel', 'cancel']]), [
            'What is your name? Send !register <name>.', 'Registration cancelled.',
        ])
    })

test('workflow ownership uses the original inbound identity and ID, not mutable listener or action fields', async () => {
    const { app, send } = fixture()
    const results = []
    app.onMessage(msg => { msg.key.remoteJid = '99@s.whatsapp.net'; msg.key.id = 'overwritten' })
    app.register(new Command().name('flow').action(async ctx => {
        ctx.webMessage.key.id = Math.random().toString()
        const flow = ctx.conversation.workflow('test')
        results.push(await flow.advance(null, step))
    }))
    await send('!flow', 'm1', { remoteJid: '11@lid', remoteJidAlt: owner })
    await send('!flow', 'm1', { remoteJid: '42:2@s.whatsapp.net' })
    await send('!flow', 'm2')
    await send('!flow', 'm1', { remoteJid: '77@s.whatsapp.net' })
    assert.deepEqual(results, ['applied', 'duplicate', 'conflict', 'applied'])
})

test('shared storage scopes revisions by app namespace, workflow, group and sender', async () => {
    const store = new MemoryConversationStore()
    const results = []
    function bot(namespace) {
        const { app, send } = fixture()
        app.useConversationStore(store, namespace)
        app.register(new Command().name('flow').requires('basic').action(async ({ conversation, query }) => {
            results.push(await conversation.workflow(query).advance(null, step))
        }))
        return send
    }
    const a = bot('a'), b = bot('b')
    const group = { remoteJid: '123-456@g.us', participant: owner }
    await a('!flow one', '1', group)
    await b('!flow one', '1', group)
    await a('!flow two', '1', group)
    await a('!flow one', '1', { ...group, participant: '23@s.whatsapp.net' })
    await a('!flow one', '1', { ...group, remoteJid: '123@g.us' })
    await a('!flow one', '2', group)
    assert.deepEqual(results, ['applied', 'applied', 'applied', 'applied', 'applied', 'conflict'])
})

for (const mode of ['dynamic', 'compiled']) {
    test(`${mode}: workflows reject missing identity, malformed senders and missing IDs without consulting the store`, async () => {
        let hydrationCalls = 0
        const { app, send } = fixture(undefined, { async groupMetadata() { hydrationCalls++; throw new Error('unexpected hydration') } })
        app.useExecutionMode(mode)
        const errors = [], attempts = []
        let calls = 0
        const store = { async read() { calls++; return null }, async commit() { calls++; return 'applied' } }
        assert.throws(() => app.useConversationStore(store, '   '), TypeError)
        app.useConversationStore(store, 'app')
        assert.throws(() => app.useConversationStore(store, 'other'), /already/)
        const command = new Command().name('flow').requires('basic').action(async ({ conversation }) => {
            attempts.push(true)
            // Error hooks force full group hydration under Prism. Malformed senders
            // cannot hydrate, so capture workflow errors inside this basic action.
            try { await conversation.workflow('one').read() }
            catch (error) { errors.push(error.message) }
        })
        assert.equal(command.getContextRequirements().requirement, 'basic')
        app.register(command)
        const invalid = [
            ...[null, ':1@lid', '42:bad@s.whatsapp.net', '42_@lid'].map(participant => ['1', { participant }]),
            ['', { participant: owner }],
            ['1', { participant: owner, fromMe: true }],
        ]
        for (const [id, key] of invalid) {
            const previous = attempts.length
            await send('!flow', id, { remoteJid: '123@g.us', ...key })
            assert.equal(attempts.length, previous + 1, 'workflow action must actually run')
            assert.equal(errors.length, attempts.length)
            assert.equal(errors.at(-1), 'Workflow requires a sender, chat and message ID')
            assert.equal(calls, 0)
        }
        assert.equal(errors.length, 6)
        assert.equal(hydrationCalls, 0)
        // Positive control: the same action can read storage for a valid owner.
        await send('!flow', 'valid', { remoteJid: '123@g.us', participant: owner })
        assert.equal(attempts.length, 7)
        assert.equal(errors.length, 6)
        assert.equal(calls, 1)
        assert.equal(hydrationCalls, 0)
    })

    test(`${mode}: full-context workflow fails closed when group hydration fails`, async () => {
        let hydrationCalls = 0, actions = 0, errors = 0, calls = 0
        const { app, send } = fixture(undefined, { async groupMetadata() { hydrationCalls++; throw new Error('metadata unavailable') } })
        app.useExecutionMode(mode).useConversationStore({ async read() { calls++; return null }, async commit() { calls++; return 'applied' } }, 'app')
        const command = new Command().name('flow').requires('basic').action(async ({ conversation }) => {
            actions++
            await conversation.workflow('one').read()
        }).onError(() => { errors++ })
        assert.equal(command.getContextRequirements().requirement, 'groupMetadata')
        app.register(command)
        await send('!flow', '1', { remoteJid: '123@g.us', participant: owner })
        assert.equal(hydrationCalls, 1)
        assert.equal(actions, 0)
        assert.equal(errors, 0, 'hydration precedes the command error lifecycle')
        assert.equal(calls, 0)
    })
}

test('only one concurrent action can advance a revision; authorization denial and cancelled handles cannot write', async () => {
    const { app, send } = fixture()
    const results = [], errors = [], spans = []
    let release, escaped
    const gate = new Promise(resolve => { release = resolve })
    app.trace(s => s.on('conversation', event => spans.push(event)))
    app.register(new Command().name('flow').action(async ({ conversation, query }) => {
        const flow = conversation.workflow('signup')
        escaped = flow
        const current = await flow.read()
        if (query === 'cancel') conversation.cancel()
        results.push(await flow.advance(current?.revision ?? null, step, {
            authorize: async () => {
                if (query === 'race') await gate
                return query !== 'deny'
            },
        }))
    }).onError((_, error) => { errors.push(error.message) }))
    await send('!flow deny', '1')
    await send('!flow cancel', '2')
    const first = send('!flow race', '3')
    await tick()
    await send('!flow win', '4')
    release()
    await first
    await send('!flow win', '4')
    assert.deepEqual(results, ['applied', 'conflict', 'duplicate'])
    assert.deepEqual(errors, ['Conversation transition denied', 'Conversation cancelled'])
    await assert.rejects(escaped.read(), /cancelled/)
    assert.ok(spans.length > 0)
    assert.doesNotMatch(JSON.stringify(spans), /Ada|whatsapp|signup|confirm/)
})

test('standalone shutdown drains a submitted write and command finalization before disconnecting', async () => {
    const events = []
    const { app, send } = fixture(async () => { events.push('disconnect') })
    let release, entered
    const started = new Promise(resolve => { entered = resolve })
    const gate = new Promise(resolve => { release = resolve })
    app.useConversationStore({
        async read() { return null },
        async commit() { entered(); await gate; events.push('commit'); return 'applied' },
    }, 'bot')
    app.register(new Command().name('flow').action(async ({ conversation }) => {
        await assert.rejects(app.stop(), /own conversation/)
        await conversation.workflow('test').advance(null, step)
    }).onError((_, error) => { events.push(error.message) })
        .onFinally(async () => { await tick(); events.push('finalize') }))
    await app.run()
    const action = send('!flow', '1')
    await started
    const stopping = app.stop()
    await tick()
    assert.deepEqual(events, [])
    release()
    await Promise.all([action, stopping])
    assert.deepEqual(events, ['commit', 'Conversation cancelled', 'finalize', 'disconnect'])
})
