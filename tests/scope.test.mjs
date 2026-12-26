import { fixtureTransport } from './helpers/transport.mjs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Command, Yabai, t, stop } from 'yabai'

function fixture() {
    const bot = {}, errors = []
    const conn = { logger: { warn() {}, error(details) { errors.push(details.err) } } }
    const message = (text, admin = true) => ({
        text, kind: 'group', key: { id: 'message' }, mentions: [], replies: [],
        sender: { lid: 'alice', isAdmin: () => admin }, chat: { id: 'room' },
        async reply(value) { this.replies.push(value.text) },
        clone(overrides = {}) { return { ...this, ...overrides } },
    })
    const run = async (command, text, admin) => {
        const msg = message(text, admin)
        await command.handle(bot, msg, conn, '!')
        return msg.replies
    }
    return { bot, conn, errors, message, run }
}

test('global context, schemas, hooks and shared state propagate through local intermediate groups', async () => {
    const { run, errors } = fixture(), order = []
    const root = new Command().name('root').as('global')
        .state('count', 0).decorate('label', 'root')
        .derive(() => { order.push('derive'); return { seed: 2 } })
        .options({ count: t.int().default(3) })
        .arguments({ name: t.string().required() })
        .resolve(ctx => { order.push('resolve'); return { total: ctx.seed * ctx.options.count } })
        .onBeforeAction(() => { order.push('before') })
        .onAfterAction(() => { order.push('after') })
        .onFinally((_, outcome) => { order.push(`root:${outcome.kind}`) })
        .mount(child => child.name('middle').decorate('middleOnly', true)
            .mount(leaf => leaf.name('leaf').options({ extra: t.int().default(1) })
                .onFinally(() => { order.push('leaf:finally') })
                .action(ctx => {
                    order.push('action')
                    assert.equal(ctx.middleOnly, undefined)
                    ctx.store.count++
                    return `${ctx.label}:${ctx.args.name}:${ctx.total + ctx.options.extra}:${ctx.store.count}`
                })))
        .mount(child => child.name('sibling').action(ctx => String(++ctx.store.count)))
    assert.deepEqual(await run(root, '!root middle leaf hello --count 4 --extra 3'), ['root:hello:11:1'])
    assert.deepEqual(order.splice(0), ['derive', 'resolve', 'before', 'action', 'after', 'leaf:finally', 'root:completed'])
    assert.deepEqual(await run(root, '!root sibling hello'), ['2'])
    const leaf = root.getSubcommands().middle.getSubcommands().leaf
    leaf.store.count = 9
    assert.equal(root.store.count, 9)
    assert.equal(root.getSubcommands().sibling.store.count, 9)
    assert.deepEqual(errors, [])
})

test('scoped declarations reach one level while ancestor global declarations survive', async () => {
    const { run } = fixture()
    const root = new Command().name('root').as('global').decorate('globalField', 'g')
        .mount(child => child.name('child').as('scoped').decorate('scopedField', 's')
            .mount(mid => mid.name('mid').decorate('localField', 'l')
                .action(ctx => `${ctx.globalField}${ctx.scopedField}${ctx.localField}`)
                .mount(leaf => leaf.name('leaf').action(ctx => `${ctx.globalField}:${ctx.scopedField}:${ctx.localField}`))))
    assert.deepEqual(await run(root, '!root child mid'), ['gsl'])
    assert.deepEqual(await run(root, '!root child mid leaf'), ['g:undefined:undefined'])
})

test('global resolved authorization cannot be bypassed by redirects or intermediate local groups', async () => {
    const { run, errors } = fixture(), seen = []
    const root = new Command().name('admin').as('global')
        .guard(ctx => ctx.sender.isAdmin() || stop('admin required'))
        .options({ level: t.int().default(0) })
        .resolve(ctx => ({ permitted: ctx.options.level > 0 }))
        .authorize(ctx => { seen.push('authorize'); return ctx.permitted || stop('denied') })
        .mount(child => child.name('nested').mount(leaf => leaf.name('leaf').action(() => 'ok')))
    const leaf = root.getSubcommands().nested.getSubcommands().leaf
    const forward = new Command().name('forward').action(ctx => ctx.redirect(leaf, { query: '--level 0' }))
    assert.deepEqual(await run(root, '!admin nested leaf --level 1', false), ['admin required'])
    assert.deepEqual(await run(root, '!admin nested leaf --level 0'), ['denied'])
    assert.deepEqual(await run(root, '!admin nested leaf --level 1'), ['ok'])
    assert.deepEqual(await run(leaf, '!leaf --level 0'), ['denied'])
    assert.deepEqual(await run(forward, '!forward'), ['denied'])
    assert.equal(seen.length, 4)
    assert.deepEqual(errors, [])
    assert.throws(() => root.authorize(() => false), /before mounting/)
    assert.throws(() => root.mount(new Command().name('external').action('no')), /builder callback/)
    assert.throws(() => new Command().as('scoped').authorize(() => false).mount(c => c.name('x').action('no')), /global visibility/)
})

test('inheritance rejects duplicate fields and unrelated builders; visibility cannot change after mounting', () => {
    const root = new Command().name('root').as('global').decorate('label', 'root')
        .state('count', 0).options({ limit: t.int() })
    assert.throws(() => root.mount(c => c.name('x').decorate('label', 'child').action('x')), /Duplicate/)
    assert.throws(() => root.mount(c => c.name('x').state('count', 1).action('x')), /Duplicate/)
    assert.throws(() => root.mount(c => c.name('x').options({ limit: t.int() }).action('x')), /Duplicate/)
    assert.throws(() => root.mount(() => new Command().name('x').action('x')), /supplied/)
    assert.throws(() => root.mount(c => { root.authorize(() => false); return c.name('x').action('x') }), /before mounting/)
    assert.deepEqual(Object.keys(root.getSubcommands()), [])
    root.mount(c => c.name('x').action('x'))
    assert.throws(() => root.as('local'), /before mounting/)
})

test('inherited error hooks and finalizers handle validation failure, without running group-only actions', async () => {
    const { run, errors } = fixture(), seen = []
    const root = new Command().name('root').as('global').options({ count: t.int().required() })
        .onError((_, error) => { seen.push(error.name); return 'invalid' })
        .onFinally((_, outcome) => { seen.push(outcome.kind) })
        .mount(c => c.name('child').action(() => assert.fail('invalid action')))
    assert.deepEqual(await run(root, '!root'), [])
    assert.deepEqual(await run(root, '!root unknown'), [])
    assert.deepEqual(seen, [])
    assert.deepEqual(await run(root, '!root child'), ['invalid'])
    assert.deepEqual(seen, ['ValidationError', 'failed'])
    assert.deepEqual(errors, [])
})

test('exported declarations are sealed after first mount, but early policies remain live', async () => {
    const { run } = fixture()
    const root = new Command().name('root').as('global').decorate('first', 'a')
        .mount(c => c.name('old').action(ctx => ctx.first))
    for (const mutation of [() => root.decorate('second', 'b'), () => root.options({ later: t.int() }),
        () => root.onBeforeAction(() => {}), () => root.derive(() => ({ later: true })),
        () => root.state('later', 1), () => root.onFinally(() => {}), () => root.use(new Command())]) {
        assert.throws(mutation, /before mounting/)
    }
    root.guard(() => false).mount(c => c.name('new').action(() => 'not allowed'))
    assert.deepEqual(await run(root, '!root old'), [])
    assert.deepEqual(await run(root, '!root new'), [])
})

test('pending and failed mount builders cannot be dispatched, including leaked descendants', async () => {
    const { run } = fixture()
    const root = new Command().name('root').as('global')
    let leaked, child, pending
    assert.throws(() => root.mount(c => {
        leaked = c.name('parent').mount(n => n.name('child').action('unsafe'))
        child = leaked.getSubcommands().child
        pending = run(child, '!child')
        throw new Error('abort')
    }), /abort/)
    assert.deepEqual(await pending, [])
    assert.deepEqual(await run(child, '!child'), [])
    assert.deepEqual(await run(leaked, '!parent child'), [])
    assert.deepEqual(Object.keys(root.getSubcommands()), [])
})

test('application group registers only one routable root and validates callback', async () => {
    const { run } = fixture()
    const app = new Yabai({ transport: fixtureTransport() })
    app.group('admin', g => g.scope('group').state('count', 0)
        .mount(c => c.name('info').action(ctx => String(++ctx.store.count))))
    assert.deepEqual([...app.commands.keys()], [])
    await app.prepare()
    assert.deepEqual([...app.commands.keys()], ['admin'])
    assert.deepEqual(await run(app.commands.get('admin').cmd, '!admin info'), ['1'])
    const fresh = () => new Yabai({ transport: fixtureTransport() })
    assert.throws(() => fresh().group('bad name', g => g), /single/)
    await assert.rejects(fresh().group('bad', g => g).prepare(), /at least one child/)
    await assert.rejects(fresh().group('bad', () => new Command().name('other')).prepare(), /supplied/)
    assert.deepEqual([...app.commands.keys()], ['admin'])
})

test('hot reload replaces a command group with a fresh scope snapshot', async () => {
    const { run } = fixture()
    const app = new Yabai({ transport: fixtureTransport() })
    const dir = await mkdtemp(join(tmpdir(), 'yabai-scope-'))
    const file = join(dir, 'group.mjs')
    const source = label => `import { Command } from ${JSON.stringify(new URL('../packages/yabai/dist/index.js', import.meta.url).href)}\nexport const root = new Command().name('root').as('global').decorate('label', ${JSON.stringify(label)}).mount(c => c.name('child').action(ctx => ctx.label))`
    try {
        await writeFile(file, source('old'))
        await app.loadCommand(file)
        const old = app.commands.get('root').cmd
        assert.deepEqual(await run(old, '!root child'), ['old'])
        await writeFile(file, source('new'))
        await app.reloadCommand(file)
        const current = app.commands.get('root').cmd
        assert.notEqual(current, old)
        assert.deepEqual(await run(current, '!root child'), ['new'])
        assert.deepEqual(await run(old, '!root child'), ['old'])
    } finally { await rm(dir, { recursive: true, force: true }) }
})
