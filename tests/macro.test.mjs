import { fixtureTransport } from './helpers/transport.mjs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Command, Yabai, t, stop, MacroError } from 'yabai'

function fixture() {
    const bot = {}, errors = []
    const conn = { logger: { warn() {}, error(details) { errors.push(details.err) } } }
    const run = async (command, text, admin = true) => {
        const replies = []
        const msg = {
            text, kind: 'group', key: { id: 'message' }, mentions: [],
            sender: { lid: 'alice', isAdmin: () => admin }, chat: { id: 'room' },
            async reply(value) { replies.push(value.text) },
            clone(overrides = {}) { return { ...this, ...overrides } },
        }
        await command.handle(bot, msg, conn, '!')
        return replies
    }
    return { run, errors }
}
const code = expected => err => err instanceof MacroError && err.code === expected

test('macro registration is inert; expansion runs once and preserves command identity', async () => {
    const { run, errors } = fixture(), order = []
    let expansions = 0
    const extension = new Command().macro({
        paginate: limit => {
            expansions++
            return {
                decorator: { label: 'page' }, state: { count: 0 },
                options: { limit: t.int().default(limit) },
                arguments: { target: t.string().required() },
                derive: () => { order.push('derive'); return { started: 1 } },
                resolve: ctx => { order.push('resolve'); return { doubled: ctx.options.limit * 2 } },
                guard: () => { order.push('guard'); return true },
                authorize: ctx => { order.push('authorize'); return ctx.doubled > 0 },
                onBeforeAction: () => { order.push('before') },
                onAfterAction: () => { order.push('after') },
                onFinally: (_, outcome) => { order.push(outcome.kind) },
                category: 'utility', tags: ['search'],
            }
        },
    })
    const cmd = new Command().name('search').alias('s').use(extension)
    assert.equal(expansions, 0)
    assert.equal(cmd.meta.options.size, 0)
    assert.deepEqual(cmd.getMacroNames(), ['paginate'])
    assert.deepEqual(cmd.getAppliedMacroNames(), [])
    cmd.configure({ paginate: 10 }).configure({ paginate: 10 }).action(ctx => {
        order.push('action')
        return `${ctx.label}:${ctx.args.target}:${ctx.started}:${ctx.doubled}:${++ctx.store.count}`
    })
    assert.equal(expansions, 1)
    assert.deepEqual(cmd.getAppliedMacroNames(), ['paginate'])
    assert.throws(() => cmd.getMacroNames().push('bad'), TypeError)
    assert.equal(cmd.meta.name, 'search')
    assert.equal(cmd.meta.category, 'utility')
    assert.deepEqual([...cmd.meta.tags], ['search'])
    assert.deepEqual(await run(cmd, '!s hello --limit 4'), ['page:hello:1:8:1'])
    assert.deepEqual(order.splice(0), ['guard', 'derive', 'resolve', 'authorize', 'before', 'action', 'after', 'completed'])
    assert.deepEqual(await run(cmd, '!search hi'), ['page:hi:1:20:2'])
    assert.equal(expansions, 1)
    assert.deepEqual(errors, [])
})

test('diamond dependencies expand before their parents and deduplicate', async () => {
    const { run } = fixture(), order = [], guards = []
    const cmd = new Command().name('test').macro({
        base: value => { order.push('base'); return { state: { value }, guard: () => { guards.push('base'); return true } } },
        a: value => { order.push('a'); return { configure: { base: value }, decorator: { a: 1 }, guard: () => { guards.push('a'); return true } } },
        b: value => { order.push('b'); return { configure: { base: value }, decorator: { b: 2 }, guard: () => { guards.push('b'); return true } } },
    }).configure({ a: 5, b: 5 }).action(ctx => String(ctx.store.value + ctx.a + ctx.b))
    assert.deepEqual(order, ['a', 'base', 'b']) // factory discovery precedes dependency expansion; effects are dependency-first
    assert.deepEqual(await run(cmd, '!test'), ['8'])
    assert.deepEqual(guards, ['base', 'a', 'b'])
    assert.throws(() => cmd.configure({ base: 6 }), code('MACRO_CONFLICT'))
    assert.equal(cmd.store.value, 5)
    assert.deepEqual(await run(cmd, '!test'), ['8'])
})

test('failed expansion does not commit previous effects or mark macros as applied', async () => {
    const { run } = fixture()
    let calls = 0
    const cmd = new Command().name('test').macro({
        good: () => { calls++; return { state: { count: 0 }, guard: () => false } },
        bad: () => ({ configure: { missing: true } }),
        invalid: () => ({ cooldown: { duration: -1, scope: 'sender' } }),
    }).action(() => 'original')
    assert.throws(() => cmd.configure({ good: true, bad: true }), code('UNKNOWN_MACRO'))
    assert.throws(() => cmd.configure({ good: true, invalid: true }), /Invalid rate-limit/)
    assert.deepEqual(Object.keys(cmd.store), [])
    assert.deepEqual(await run(cmd, '!test'), ['original'])
    cmd.configure({ good: true })
    assert.equal(calls, 3)
    assert.equal(cmd.store.count, 0)
    assert.deepEqual(await run(cmd, '!test'), [])
})

test('static schema and context collisions are atomic, including aliases', () => {
    const cmd = new Command().options({ existing: t.int().alias('e') }).decorate('label', 'original')
        .macro({
            a: () => ({ state: { count: 0 }, options: { other: t.int().alias('e') } }),
            b: () => ({ state: { count: 0 }, decorator: { label: 'replacement' } }),
            c: () => ({ decorator: { sender: 'bad' } }),
            d: () => ({ state: { count: 0 } }),
            e: () => ({ state: { count: 1 } }),
        })
    assert.throws(() => cmd.configure({ a: true }), /Duplicate/)
    assert.throws(() => cmd.configure({ b: true }), /Duplicate/)
    assert.throws(() => cmd.configure({ c: true }), /Reserved/)
    assert.throws(() => cmd.configure({ d: true, e: true }), /Duplicate/)
    assert.equal(cmd.decorator.label, 'original')
    assert.deepEqual(Object.keys(cmd.store), [])
    assert.deepEqual([...cmd.meta.options.keys()], ['existing'])
    cmd.configure({ d: true })
    assert.equal(cmd.store.count, 0)
})

test('cycle, depth and breadth limits reject invalid graphs without partial application', () => {
    const cyclic = new Command().macro({ a: () => ({ configure: { b: true } }), b: () => ({ configure: { a: true } }) })
    assert.throws(() => cyclic.configure({ a: true }), err => code('MACRO_CYCLE')(err) && err.message.includes('a -> b -> a'))
    const chain = Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`m${i}`, () => i === 8 ? { state: { leaf: 1 } } : { configure: { [`m${i + 1}`]: true } }]))
    assert.throws(() => new Command().macro(chain).configure({ m0: true }), code('MACRO_LIMIT'))
    const broad = Object.fromEntries(Array.from({ length: 257 }, (_, i) => [`m${i}`, () => ({})]))
    assert.throws(() => new Command().macro(broad).configure(Object.fromEntries(Object.keys(broad).map(k => [k, true]))), code('MACRO_LIMIT'))
})

test('definition conflicts, unsafe keys, unknown effects and async results are rejected', async () => {
    const first = new Command().macro({ policy: () => ({ guard: () => false }) })
    const second = new Command().macro({ policy: () => ({ guard: () => true }) })
    const cmd = new Command().use(first).use(first).action('ok')
    assert.throws(() => cmd.use(second), code('MACRO_CONFLICT'))
    assert.throws(() => cmd.macro({ policy: () => ({}) }), code('MACRO_CONFLICT'))
    assert.throws(() => cmd.macro(JSON.parse('{"__proto__":1}')), code('INVALID_MACRO'))
    assert.throws(() => cmd.configure(JSON.parse('{"constructor":true}')), code('INVALID_MACRO'))
    assert.throws(() => cmd.macro({ get unsafe() { throw new Error('must not invoke getter') } }), code('INVALID_MACRO'))
    assert.throws(() => cmd.macro({ bad: 1 }), code('INVALID_MACRO'))
    cmd.macro({ bad: () => ({ action: () => 'bypass' }), async: async () => { throw new Error('async not supported') } })
    assert.throws(() => cmd.configure({ bad: true }), code('INVALID_MACRO'))
    assert.throws(() => cmd.configure({ async: true }), code('INVALID_MACRO'))
    await Promise.resolve()
    cmd.configure({ policy: true })
    assert.deepEqual(await fixture().run(cmd.name('test'), '!test'), [])
})

test('configured macro policies inherit through nested groups and redirects', async () => {
    const { run, errors } = fixture()
    const root = new Command().name('admin').as('global').macro({
        secure: () => ({
            guard: ctx => ctx.sender.isAdmin() || stop('admin required'),
            options: { limit: t.int().default(1) },
            authorize: ctx => ctx.options.limit > 0 || stop('denied'),
            state: { visits: 0 },
        }),
    }).configure({ secure: true }).mount(c => c.name('sub').mount(leaf => leaf.name('leaf').action(ctx => String(++ctx.store.visits))))
    const leaf = root.getSubcommands().sub.getSubcommands().leaf
    const redirect = new Command().name('forward').action(ctx => ctx.redirect(leaf, { query: '--limit 0' }))
    assert.deepEqual(await run(root, '!admin sub leaf', false), ['admin required'])
    assert.deepEqual(await run(root, '!admin sub leaf --limit 0'), ['denied'])
    assert.deepEqual(await run(redirect, '!forward'), ['denied'])
    assert.deepEqual(await run(root, '!admin sub leaf'), ['1'])
    assert.equal(root.store.visits, 1)
    assert.throws(() => root.configure({ secure: true }), code('INVALID_MACRO'))
    assert.deepEqual(errors, [])
})

test('macro cooldown uses existing atomic policy semantics and is not expanded per request', async () => {
    const { run } = fixture()
    let expanded = 0
    const extension = new Command().macro({ quota: () => { expanded++; return { cooldown: { duration: 60000, scope: 'sender', response: 'wait' } } } })
    const a = new Command().name('a').use(extension).configure({ quota: true }).action('a')
    const b = new Command().name('b').use(extension).configure({ quota: true }).action('b')
    const results = await Promise.all(Array.from({ length: 10 }, () => run(a, '!a')))
    assert.equal(results.flat().filter(x => x === 'a').length, 1)
    assert.equal(results.flat().filter(x => x === 'wait').length, 9)
    assert.deepEqual(await run(b, '!b'), ['b'])
    assert.equal(expanded, 2)
})

test('composition carries applied identity and rejects duplicate configured extensions', () => {
    const extension = new Command().macro({ feature: () => ({ state: { n: 0 } }) }).configure({ feature: true })
    const cmd = new Command().use(extension).configure({ feature: true })
    assert.equal(cmd.store.n, 0)
    assert.throws(() => cmd.use(extension), code('MACRO_CONFLICT'))
    assert.throws(() => cmd.configure({ feature: false }), code('MACRO_CONFLICT'))
})

test('reentrant configure is rejected and a failed factory can be retried', () => {
    let fail = true
    const cmd = new Command().macro({ feature: () => {
        if (fail) cmd.configure({ feature: true })
        return { state: { n: 1 } }
    } })
    assert.throws(() => cmd.configure({ feature: true }), code('INVALID_MACRO'))
    assert.deepEqual(Object.keys(cmd.store), [])
    fail = false
    cmd.configure({ feature: true })
    assert.equal(cmd.store.n, 1)
})

test('reload installs a fresh macro expansion and retains old command on expansion failure', async () => {
    const { run } = fixture()
    const app = new Yabai({ transport: fixtureTransport() })
    const dir = await mkdtemp(join(tmpdir(), 'yabai-macro-'))
    const file = join(dir, 'command.mjs')
    const source = (label, config = 'label') => `import { Command } from ${JSON.stringify(new URL('../packages/yabai/dist/index.js', import.meta.url).href)}\nexport const command = new Command().name('test').macro({label: value => ({ decorator: { label: value } })}).configure({ ${config}: ${JSON.stringify(label)} }).action(ctx => ctx.label)`
    try {
        await writeFile(file, source('old'))
        await app.loadCommand(file)
        const old = app.commands.get('test').cmd
        assert.deepEqual(await run(old, '!test'), ['old'])
        await writeFile(file, source('invalid', 'missing'))
        await assert.rejects(app.reloadCommand(file), code('UNKNOWN_MACRO'))
        assert.equal(app.commands.get('test').cmd, old)
        await writeFile(file, source('new'))
        await app.reloadCommand(file)
        const current = app.commands.get('test').cmd
        assert.notEqual(current, old)
        assert.deepEqual(await run(current, '!test'), ['new'])
        assert.deepEqual(await run(old, '!test'), ['old'])
    } finally { await rm(dir, { recursive: true, force: true }) }
})
