import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Command, Yabai, YabaiPlugin, PluginError, t } from '../dist/index.js'

const deferred = () => {
    let resolve, reject
    const promise = new Promise((ok, fail) => { resolve = ok; reject = fail })
    return { promise, resolve, reject }
}
const logger = { info() {}, warn() {}, error() {}, trace() {}, debug() {}, child() { return this } }
const conn = { logger }
const message = text => ({ key: { remoteJid: '12345@s.whatsapp.net', id: 'test' }, message: { conversation: text } })
const fixture = (events = [], connect, disconnect) => new Yabai({
    auth: Promise.resolve({}),
    baileys: () => ({
        connection: null,
        async connect() { events.push('connect'); await connect?.() },
        async disconnect() { events.push('disconnect'); await disconnect?.() },
    }),
}).useLogger(logger).usePrefix('!')
const dispatch = (app, text) => app.handle(message(text), conn)
const plugin = name => new YabaiPlugin({ name })
const code = expected => error => error instanceof PluginError && error.code === expected

test('diamond dependencies resolve and initialize once; shutdown reverses dependency and hook order', async () => {
    const events = []
    const database = plugin('db').decorate('db', { connected: false }).state('queries', 0)
        .onStart(async ({ db, store }) => { events.push('db:start'); db.connected = true; store.queries++ })
        .onStop(({ db }) => { assert.equal(db.connected, true); db.connected = false; events.push('db:stop') })
    const a = plugin('a').use(database).onStart(({ db }) => { assert.equal(db.connected, true); events.push('a:start') })
        .onStop(() => { events.push('a:stop:1') }).onStop(() => { events.push('a:stop:2') })
    const b = plugin('b').use(database).onStart(() => { events.push('b:start') }).onStop(() => { events.push('b:stop') })
    const app = fixture(events).use(a).use(b).use(database)
        .onApplicationStart(({ store }) => { assert.equal(store.queries, 1); events.push('app:start') })
        .onApplicationStop(() => { events.push('app:stop') })
    assert.deepEqual(app.pluginNames, [])
    assert.throws(() => app.store, code('PLUGIN_STATE'))
    await Promise.all([app.prepare(), app.prepare()])
    assert.deepEqual(app.pluginNames, ['db', 'a', 'b'])
    assert.deepEqual(events, [])
    assert.equal(app.applicationPhase, 'prepared')
    assert.equal(app.store.queries, 0)
    await Promise.all([app.run(), app.run()])
    assert.deepEqual(events, ['db:start', 'a:start', 'b:start', 'app:start', 'connect'])
    assert.equal(app.applicationPhase, 'running')
    await Promise.all([app.stop(), app.stop()])
    assert.deepEqual(events, ['db:start', 'a:start', 'b:start', 'app:start', 'connect', 'disconnect', 'app:stop', 'b:stop', 'a:stop:2', 'a:stop:1', 'db:stop'])
    assert.equal(app.applicationPhase, 'prepared')
})

test('async loaders, default modules, and shared factory results are deduplicated without eager invocation', async () => {
    let loads = 0, starts = 0
    const common = plugin('common').onStart(() => { starts++ })
    const load = async () => { loads++; return { default: common } }
    const dir = await mkdtemp(join(tmpdir(), 'yabai-plugin-'))
    try {
        const filename = join(dir, 'module.mjs')
        await writeFile(filename, `import { YabaiPlugin } from ${JSON.stringify(new URL('../dist/index.js', import.meta.url).href)}; export default new YabaiPlugin({ name: 'dynamic' }).decorate('loaded', true);`)
        const app = fixture().use(plugin('one').use(load)).use(plugin('two').use(load)).use(import(pathToFileURL(filename).href)).use(Promise.resolve(common))
        assert.equal(loads, 0)
        await app.run()
        assert.equal(loads, 1)
        assert.equal(starts, 1)
        assert.deepEqual(app.pluginNames, ['common', 'one', 'two', 'dynamic'])
        assert.equal(app.applicationContext.loaded, true)
        await app.stop()
    } finally { await rm(dir, { recursive: true, force: true }) }
})

test('plugin builder is immutable and per-application primitive state is independent', async () => {
    const original = plugin('counter')
    const counter = original.state('count', 0).extend(seed => seed.decorate('resource', { id: Symbol() }))
    const a = fixture().use(counter), b = fixture().use(counter), c = fixture().use(original)
    await Promise.all([a.prepare(), b.prepare(), c.prepare()])
    a.store.count++
    assert.equal(b.store.count, 0)
    assert.equal(c.store.count, undefined)
    assert.notEqual(a.applicationContext.resource, b.applicationContext.resource)
})

test('cycles, incompatible identities, invalid modules, and rejected sources fail before startup or publication', async () => {
    let a, b
    a = plugin('a').use(() => b)
    b = plugin('b').use(() => a)
    const cases = [
        [fixture().use(a), 'PLUGIN_CYCLE'],
        [fixture().use(plugin('duplicate')).use(plugin('duplicate')), 'PLUGIN_CONFLICT'],
        [fixture().use({ default: {} }), 'INVALID_PLUGIN'],
        [fixture().use(Promise.reject(new Error('import failed'))), 'INVALID_PLUGIN'],
    ]
    for (const [app, expected] of cases) {
        app.command('ping', seed => seed.action('pong'))
        await assert.rejects(app.run(), code(expected))
        assert.equal(app.commands.size, 0)
        assert.equal(app.applicationPhase, 'failed')
        await assert.rejects(app.prepare(), code(expected))
    }
})

test('staging is atomic for duplicate fields, duplicate commands, and invalid extension identity', async () => {
    const app = fixture().use(plugin('one').decorate('value', 1)).use(plugin('two').decorate('value', 2))
    await assert.rejects(app.prepare(), /Duplicate or unsafe decorator/)
    assert.equal(app.commands.size, 0)
    const duplicate = fixture().use(plugin('a').command('same', seed => seed.action('a'))).command('same', seed => seed.action('b'))
    await assert.rejects(duplicate.prepare(), /Duplicate subcommand/)
    assert.equal(duplicate.commands.size, 0)
    const invalid = fixture().extend(() => new Command().as('global'))
    await assert.rejects(invalid.prepare(), /supplied builder/)
    const invalidScope = fixture().extend(seed => seed.scope('private'))
    await assert.rejects(invalidScope.prepare(), /unnamed global builder/)
})

test('plugin commands and application groups share typed state, global hooks, schemas, macros and authorization', async () => {
    const events = []
    const policy = plugin('policy').state('count', 0).decorate('label', 'shared')
        .extend(seed => seed.guard(({ text }) => !text.includes('deny'))
            .options({ amount: t.int().default(2) })
            .derive(() => ({ seed: 1 }))
            .resolve(({ seed, options }) => ({ total: seed + options.amount }))
            .authorize(({ total }) => total < 10)
            .macro({ counted: n => ({ decorator: { extra: n } }) })
            .onBeforeAction(() => { events.push('before') })
            .onFinally((_, outcome) => { events.push(outcome.kind) }))
        .command('plugin', seed => seed.configure({ counted: 3 }).action(ctx => { events.push([ctx.label, ctx.total, ctx.extra, ++ctx.store.count]) }))
    const app = fixture().use(policy).state('requests', 0)
        .command('app', seed => seed.configure({ counted: 4 }).action(ctx => { events.push([ctx.label, ctx.total, ctx.extra, ++ctx.store.count]); ctx.store.requests++ }))
        .group('group', seed => seed.configure({ counted: 5 }).mount(child => child.name('leaf')
            .action(ctx => { events.push([ctx.label, ctx.total, ctx.extra, ++ctx.store.count]) })))
    await dispatch(app, '!app') // never execute before preparation/startup
    await app.prepare()
    await dispatch(app, '!app')
    assert.deepEqual(events, [])
    assert.deepEqual([...app.commands.keys()], ['plugin', 'app', 'group'])
    await app.run()
    await dispatch(app, '!plugin --amount 3')
    await dispatch(app, '!app')
    await dispatch(app, '!group leaf')
    await dispatch(app, '!app deny')
    await dispatch(app, '!app --amount 20')
    assert.deepEqual(events, ['before', ['shared', 4, 3, 1], 'completed', 'before', ['shared', 3, 4, 2], 'completed', 'before', ['shared', 3, 5, 3], 'completed', 'skipped', 'skipped'])
    assert.equal(app.store.count, 3)
    assert.equal(app.store.requests, 1)
    await app.stop()
    await dispatch(app, '!app')
    assert.equal(app.store.count, 3)
})

test('application policy tree rejects standalone registration, foreign redirects and direct dispatch outside lifecycle', async () => {
    const events = []
    const foreign = new Command().name('foreign').action(() => { events.push('foreign') })
    const app = fixture().extend(seed => seed.guard(() => true))
        .command('target', seed => seed.action(() => { events.push('target') }))
        .command('redirect', seed => seed.action(async ctx => {
            await assert.rejects(ctx.redirect(foreign), /outside the application policy tree/)
            await ctx.redirect(app.commands.get('target').cmd)
        }))
    assert.throws(() => app.register(foreign), code('PLUGIN_STATE'))
    assert.throws(() => fixture().register(foreign).use(plugin('bad')), code('PLUGIN_STATE'))
    await assert.rejects(app.loadCommand('/not-used'), code('PLUGIN_STATE'))
    await app.prepare()
    await app.commands.get('target').cmd.handle(app, { text: '!target', kind: 'private' }, conn, '!')
    assert.deepEqual(events, [])
    await app.run()
    app.commands.set('foreign', { cmd: foreign }) // mutable legacy map cannot bypass managed dispatch
    await dispatch(app, '!foreign')
    await dispatch(app, '!redirect')
    assert.deepEqual(events, ['target'])
    await app.stop()
})

test('startup failure rolls back every entered plugin including a partially initialized plugin', async () => {
    const events = []
    const db = plugin('db').onStart(() => { events.push('db:start') }).onStop(() => { events.push('db:stop') })
    const broken = plugin('broken').use(db).onStart(() => { events.push('broken:start'); throw Error('boom') }).onStop(() => { events.push('broken:stop') })
    const app = fixture(events).use(broken).use(plugin('never').onStart(() => { events.push('never:start') }))
    await assert.rejects(app.run(), error => code('PLUGIN_START')(error) && error.cause.message === 'boom')
    assert.deepEqual(events, ['db:start', 'broken:start', 'broken:stop', 'db:stop'])
    assert.equal(app.applicationPhase, 'prepared')
    await app.stop()
    assert.equal(events.length, 4)
})

test('failed transport connection rolls back plugins and disconnects; successful cleanup permits restart', async () => {
    const events = []
    let attempts = 0
    const app = fixture(events, () => { if (++attempts === 1) throw Error('connect failure') })
        .use(plugin('db').onStart(() => { events.push('start') }).onStop(() => { events.push('stop') }))
    await assert.rejects(app.run(), code('PLUGIN_START'))
    assert.deepEqual(events, ['start', 'connect', 'disconnect', 'stop'])
    await app.run()
    await app.stop()
    assert.deepEqual(events, ['start', 'connect', 'disconnect', 'stop', 'start', 'connect', 'disconnect', 'stop'])
})

test('shutdown attempts every cleanup even on failures, reports aggregate error and prevents unsafe restart', async () => {
    const events = []
    const a = plugin('a').onStop(() => { events.push('a:stop'); throw Error('a') })
    const b = plugin('b').use(a).onStop(() => { events.push('b:stop'); throw Error('b') })
    const app = fixture(events, undefined, () => { throw Error('disconnect') }).use(b)
    await app.run()
    await assert.rejects(app.stop(), error => code('PLUGIN_STOP')(error) && error.cause.errors.length === 3)
    assert.deepEqual(events, ['connect', 'disconnect', 'b:stop', 'a:stop'])
    assert.equal(app.applicationPhase, 'failed')
    await assert.rejects(app.run(), code('PLUGIN_STATE'))
})

test('stop during startup cancels further initialization and does not connect', async () => {
    const entered = deferred(), gate = deferred(), events = []
    const slow = plugin('slow').onStart(async () => { entered.resolve(); await gate.promise; events.push('slow:ready') })
        .onStop(() => { events.push('slow:stop') })
    const app = fixture(events).use(slow).use(plugin('later').onStart(() => { events.push('later:start') }))
    const running = app.run()
    const failure = assert.rejects(running, code('PLUGIN_START'))
    await entered.promise
    const stopping = app.stop()
    gate.resolve()
    await Promise.all([failure, stopping])
    assert.deepEqual(events, ['slow:ready', 'slow:stop'])
})

test('shutdown drains admitted handlers before disconnecting and releasing plugin resources', async () => {
    const entered = deferred(), gate = deferred(), events = []
    const app = fixture(events).use(plugin('db').onStop(() => { events.push('db:stop') }))
        .command('slow', seed => seed.action(async () => { events.push('action'); entered.resolve(); await gate.promise; events.push('done') }))
    await app.run()
    const handling = dispatch(app, '!slow')
    await entered.promise
    const stopping = app.stop()
    await dispatch(app, '!slow')
    assert.deepEqual(events, ['connect', 'action'])
    gate.resolve()
    await Promise.all([handling, stopping])
    assert.deepEqual(events, ['connect', 'action', 'done', 'disconnect', 'db:stop'])
})

test('lifecycle reentrancy fails explicitly instead of deadlocking, declarations seal at prepare', async () => {
    const app = fixture().onApplicationStart(async () => {
        await assert.rejects(app.stop(), code('PLUGIN_STATE'))
        await assert.rejects(app.prepare(), code('PLUGIN_STATE'))
    }).command('test', seed => seed.action(async () => { await assert.rejects(app.stop(), code('PLUGIN_STATE')) }))
    const preparing = app.prepare()
    assert.throws(() => app.use(plugin('late')), code('PLUGIN_STATE'))
    await preparing
    await app.run()
    await dispatch(app, '!test')
    await app.stop()
})


test('application macros are available in deep descendants, while group-local definitions are not exported', async () => {
    let expansions = 0
    const results = []
    const app = fixture().extend(seed => seed.macro({ feature: n => { expansions++; return { decorator: { value: n } } } }))
        .group('one', seed => seed.mount(child => child.name('middle').mount(leaf => leaf.name('leaf')
            .configure({ feature: 3 }).action(ctx => { results.push(ctx.value) }))))
        .group('two', seed => seed.configure({ feature: 5 }).macro({ local: () => ({}) })
            .mount(child => {
                assert.deepEqual(child.getMacroNames(), ['feature'])
                assert.deepEqual(child.getAppliedMacroNames(), ['feature'])
                return child.name('leaf').configure({ feature: 5 }).action(ctx => { results.push(ctx.value) })
            }))
    await app.run()
    await dispatch(app, '!one middle leaf')
    await dispatch(app, '!two leaf')
    assert.deepEqual(results, [3, 5])
    assert.equal(expansions, 2)
    await app.stop()
})

test('managed commands reject pre-authorization hears hooks and rejected async declarations', async () => {
    const hears = fixture().command('bad', seed => seed.hears(() => false).action('no'))
    await assert.rejects(hears.prepare(), /Hears hooks are standalone-only/)
    const compose = fixture().command('bad', seed => seed.use(new Command().hears(() => false)).action('no'))
    await assert.rejects(compose.prepare(), /Hears hooks are standalone-only/)
    const asyncDeclaration = fixture().extend(async () => { throw Error('unsupported') })
    await assert.rejects(asyncDeclaration.prepare(), /must be synchronous/)
})
