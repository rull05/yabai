import { fixtureTransport } from './helpers/transport.mjs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Command, Yabai, YabaiPlugin, t, stop, skip, ExecutionError } from '../dist/index.js'

const fixture = mode => {
    const logs = [], replies = [], events = []
    const bot = { executionMode: mode }
    const logger = { warn(value, msg) { logs.push(['warn', msg]) }, error({ err }, msg) { logs.push(['error', msg, err.message]) } }
    const conn = { logger }
    const run = async (command, text, admin = true) => {
        const message = { kind: 'group', text, key: { id: 'test' }, mentions: [], sender: { id: 'sender', isAdmin: () => admin }, chat: { id: 'chat' },
            async reply(value) { replies.push(value.text) }, clone(overrides = {}) { return { ...this, ...overrides } } }
        try { await command.handle(bot, message, conn, '!') }
        catch (error) { events.push(['throw', error.message]) }
    }
    return { bot, conn, run, replies, events, logs }
}

function scenario(f, behavior) {
    const { events } = f
    return new Command().name('run')
        .guard(ctx => { events.push('guard'); return behavior === 'guard-error' ? undefined : ctx.sender.isAdmin() || stop('denied') })
        .derive(() => { events.push('derive'); return behavior === 'derive-stop' ? stop('derive') : { started: true } })
        .arguments({ query: t.string().required() })
        .options({ count: t.int().default(1) })
        .resolve(async ctx => { events.push(['resolve', ctx.args.query, ctx.options.count]); if (behavior === 'resolve-error') throw Error('resolve failure'); return { doubled: ctx.options.count * 2 } })
        .authorize(ctx => { events.push('authorize'); return ctx.doubled !== 4 })
        .rateLimit({ duration: 60_000, limit: 2, scope: 'sender', response: 'quota' })
        .onBeforeAction(() => { events.push('before'); return behavior === 'before-stop' ? stop('before') : undefined })
        .wrap(async (ctx, next) => { events.push('wrap-in'); const result = await next(); events.push('wrap-out'); return result })
        .action(ctx => { events.push(['action', ctx.doubled]); if (behavior === 'action-error' || behavior === 'error-hook-error') throw Error('action failure'); if (behavior === 'action-skip') return skip(); return 'first' })
        .action(async () => { events.push('action2'); return ['second', 'third'] })
        .onAfterAction(ctx => { events.push(['after', ctx.result]); return behavior === 'after-stop' ? stop('after') : 'after' })
        .onError((ctx, error) => { events.push(['error', error.name, error.message]); if (behavior === 'error-hook-error') throw Error('error hook failure'); return 'handled' })
        .onFinally((ctx, outcome) => { events.push(['finally1', outcome.kind, outcome.stage]); if (behavior === 'finalizer-error') throw Error('cleanup failure') })
        .onFinally((ctx, outcome) => { events.push(['finally2', outcome.kind, outcome.stage]) })
}

test('dynamic and compiled engines agree across lifecycle outcomes and quotas', async () => {
    for (const behavior of ['normal', 'guard-error', 'derive-stop', 'resolve-error', 'before-stop', 'action-error', 'action-skip', 'after-stop', 'error-hook-error', 'finalizer-error']) {
        const snapshots = []
        for (const mode of ['dynamic', 'compiled']) {
            const f = fixture(mode), cmd = scenario(f, behavior)
            for (const [input, admin] of [['!run hello --count 2', false], ['!run', true], ['!run hello --count invalid', true], ['!run hello --count 2', true], ['!run "hello world"', true], ['!run hello', true], ['!run hello', true]]) await f.run(cmd, input, admin)
            snapshots.push({ events: f.events, replies: f.replies, logs: f.logs })
        }
        assert.deepEqual(snapshots[1], snapshots[0], behavior)
    }
})

test('plan info is immutable and unused stages are eliminated', async () => {
    const f = fixture('compiled'), cmd = new Command().name('run').action('pong')
    const info = cmd.getExecutionPlanInfo()
    assert.deepEqual(info.stages, ['action'])
    assert.ok(Object.isFrozen(info) && Object.isFrozen(info.stages))
    assert.equal(info.handlers, 1)
    for (let i = 0; i < 20; i++) await f.run(cmd, '!run')
    assert.equal(cmd.getExecutionPlanInfo(), info)
    assert.equal(f.replies.length, 20)
})

test('handler mutations, hook registration and composition invalidate cached plans', async () => {
    const f = fixture('compiled'), cmd = new Command().name('run').action('first')
    let info = cmd.getExecutionPlanInfo()
    const changed = () => { const next = cmd.getExecutionPlanInfo(); assert.ok(next.revision > info.revision); info = next }
    cmd.handler[0] = () => 'second'; changed()
    cmd.handler = [() => 'third']; changed()
    cmd.handler.push(() => 'fourth'); changed()
    cmd.onBeforeAction(() => { f.events.push('before') }); changed()
    cmd.use(new Command().guard(() => true).onFinally(() => { f.events.push('finally') })); changed()
    await f.run(cmd, '!run')
    assert.deepEqual(f.replies, ['third', 'fourth'])
    assert.deepEqual(f.events, ['before', 'finally'])
})

test('ancestor changes and mounting invalidate child plans; guards apply to redirects', async () => {
    const f = fixture('compiled'), leaf = new Command().name('leaf').action('leaf')
    const old = leaf.getExecutionPlanInfo()
    const parent = new Command().name('root').mount(leaf)
    const mounted = leaf.getExecutionPlanInfo(); assert.ok(mounted.revision > old.revision)
    parent.guard(() => stop('denied'))
    const forward = new Command().name('run').action(ctx => ctx.redirect(leaf))
    await f.run(forward, '!run')
    assert.deepEqual(f.replies, ['denied'])
    assert.ok(leaf.getExecutionPlanInfo().revision > mounted.revision)
    parent.rateLimit({ duration: 60_000, limit: 1, scope: 'sender' })
    assert.ok(leaf.getExecutionPlanInfo().stages.includes('rateLimit'))
})

test('running execution retains its action snapshot across mutations', async () => {
    const f = fixture('compiled')
    let release, entered
    const gate = new Promise(r => { release = r }), started = new Promise(r => { entered = r })
    const cmd = new Command().name('run').action(async () => { entered(); await gate; return 'old' })
    const running = f.run(cmd, '!run'); await started
    cmd.handler[0] = () => 'new'
    await f.run(cmd, '!run'); release(); await running
    assert.deepEqual(f.replies, ['new', 'old'])
})

test('action wrappers run after authorization, nest in order and cannot repeat or escape next', async () => {
    for (const mode of ['dynamic', 'compiled']) {
        const f = fixture(mode); let saved
        const cmd = new Command().name('run').guard(ctx => ctx.sender.isAdmin())
            .wrap(async (_, next) => { f.events.push('outer'); saved = next; const value = await next(); assert.throws(next, error => error.code === 'INVALID_WRAPPER'); return value + '!' })
            .wrap(async (_, next) => { f.events.push('inner'); return await next() })
            .action(() => { f.events.push('action'); return 'ok' })
        await f.run(cmd, '!run', false); assert.deepEqual(f.events, [])
        await f.run(cmd, '!run', true)
        assert.deepEqual(f.events, ['outer', 'inner', 'action']); assert.deepEqual(f.replies, ['ok!'])
        assert.throws(saved, error => error instanceof ExecutionError && error.code === 'INVALID_WRAPPER')
    }
})

test('detached wrapper continuation settles before finalization', async () => {
    for (const mode of ['dynamic', 'compiled']) {
        const f = fixture(mode)
        const cmd = new Command().name('run').wrap((_, next) => { void next(); return 'wrapper' })
            .action(async () => { await new Promise(r => setImmediate(r)); f.events.push('action'); return 'inner' })
            .onFinally(() => { f.events.push('finally') })
        await f.run(cmd, '!run'); assert.deepEqual(f.events, ['action', 'finally']); assert.deepEqual(f.replies, ['wrapper'])
    }
})

test('managed applications compile async plugin commands on preparation and can switch engines', async () => {
    const logger = { info() {}, warn() {}, error() {}, trace() {}, debug() {}, child() { return this } }
    const conn = { logger }
    let executions = 0
    const plugin = new YabaiPlugin({ name: 'compiler' }).command('ping', seed => seed.action(() => { executions++ }))
    const app = new Yabai({ transport: fixtureTransport({ async connect() {}, async disconnect() {} }) })
        .useLogger(logger).usePrefix('!').use(async () => plugin).compile()
    assert.equal(app.executionMode, 'compiled')
    await app.prepare()
    const cmd = app.commands.get('ping').cmd, info = cmd.getExecutionPlanInfo()
    await app.run()
    const msg = () => ({ key: { remoteJid: '12345@s.whatsapp.net', id: 'test' }, message: { conversation: '!ping' } })
    await app.handle(msg(), conn)
    assert.equal(cmd.getExecutionPlanInfo(), info)
    app.useExecutionMode('dynamic'); await app.handle(msg(), conn)
    assert.equal(executions, 2)
    await app.stop()
    assert.throws(() => app.useExecutionMode('other'), /Invalid execution mode/)
})

test('compiled parser snapshots follow public metadata edits and mutable parser policies', async () => {
    for (const mode of ['dynamic', 'compiled']) {
        const f = fixture(mode)
        const cmd = new Command().name('run').options({ count: t.int().alias('n').default(1) })
            .action(ctx => String(ctx.options.count)).onError((_, error) => 'error:' + error.name)
        await f.run(cmd, '!run -n 3')
        // Validator hooks remain declared; parsing must see the current metadata, not a stale alias table.
        cmd.meta.options.set('count', t.int().alias('c').default(1))
        await f.run(cmd, '!run -c 4')
        await f.run(cmd, '!run -n 5')
        const policy = { duplicateScalars: 'last' }
        cmd.meta.parserPolicy = policy
        await f.run(cmd, '!run -c 1 -c 2')
        policy.duplicateScalars = 'error'
        await f.run(cmd, '!run -c 1 -c 2')
        assert.deepEqual(f.replies, ['3', '4', 'error:ValidationError', '2', 'error:ValidationError'])
    }
})

test('switching execution engines does not reset shared admission quotas', async () => {
    const f = fixture('dynamic')
    const cmd = new Command().name('run').cooldown({ duration: 60_000, scope: 'sender', response: 'limited' }).action('ok')
    await f.run(cmd, '!run'); f.bot.executionMode = 'compiled'; await f.run(cmd, '!run')
    f.bot.executionMode = 'dynamic'; await f.run(cmd, '!run')
    assert.deepEqual(f.replies, ['ok', 'limited', 'limited'])
})

test('compiled concurrent dispatch cannot exceed admission quota', async () => {
    const f = fixture('compiled')
    const cmd = new Command().name('run').rateLimit({ duration: 60_000, limit: 3, scope: 'sender', response: 'limited' }).action('ok')
    await Promise.all(Array.from({ length: 30 }, () => f.run(cmd, '!run')))
    assert.equal(f.replies.filter(v => v === 'ok').length, 3)
    assert.equal(f.replies.filter(v => v === 'limited').length, 27)
})
