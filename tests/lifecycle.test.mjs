import assert from 'node:assert/strict'
import { test } from 'node:test'
import { performance } from 'node:perf_hooks'
import { Command, t, stop, skip, ExecutionError, isExecutionControl } from '../dist/index.js'

const fixture = ({ allowLoggedErrors = false } = {}) => {
    const bot = {}, errors = []
    const conn = { logger: { warn() {}, error(details) { errors.push(details.err); if (!allowLoggedErrors) throw details.err } } }
    const message = (text, { id = 'alice', chat = 'room', admin = false, kind = 'group', pn } = {}) => ({
        text, kind, mentions: [], replies: [], key: { id: 'message' },
        sender: { id, pn, isAdmin: () => admin }, chat: { id: chat },
        async reply(value) { this.replies.push(value) },
        clone(overrides = {}) { return { ...this, ...overrides } },
    })
    const run = async (command, text, options) => {
        const msg = message(text, options)
        await command.handle(bot, msg, conn, '!')
        return msg.replies.map(reply => reply.text)
    }
    return { bot, errors, conn, run, message }
}

test('guards run before derive and validation; resolved authorization sees validated values', async () => {
    const { run } = fixture(), order = []
    const command = new Command().name('run').scope('group')
        .guard(ctx => { order.push('guard'); assert.equal(ctx.options, undefined); return ctx.sender.isAdmin() || stop('denied') })
        .derive(() => { order.push('derive'); return { derived: true } })
        .options({ count: t.int().required() })
        .resolve(ctx => { order.push('resolve'); return { total: ctx.options.count * 2 } })
        .authorize(ctx => { order.push('authorize'); return ctx.total === 4 })
        .onBeforeAction(() => { order.push('before') })
        .action(() => { order.push('action'); return 'ok' })
        .onAfterAction(() => { order.push('after') })
        .onFinally((ctx, outcome) => { order.push(outcome.kind) })
    assert.deepEqual(await run(command, '!run'), ['denied'])
    assert.deepEqual(order.splice(0), ['guard', 'stopped'])
    assert.deepEqual(await run(command, '!run --count 3', { admin: true }), [])
    assert.deepEqual(order.splice(0), ['guard', 'derive', 'resolve', 'authorize', 'skipped'])
    assert.deepEqual(await run(command, '!run --count 2', { admin: true }), ['ok'])
    assert.deepEqual(order, ['guard', 'derive', 'resolve', 'authorize', 'before', 'action', 'after', 'completed'])
})

test('only true allows a guard; unexpected values fail closed', async () => {
    const { run } = fixture()
    for (const value of [undefined, null, 1, 'yes', { kind: 'stop' }]) {
        let error, outcome
        const command = new Command().name('run').guard(() => value)
            .action(() => assert.fail('guard bypassed'))
            .onError((_, err) => { error = err })
            .onFinally((_, result) => { outcome = result })
        await run(command, '!run')
        assert.ok(error instanceof ExecutionError)
        assert.equal(error.code, 'INVALID_GUARD')
        assert.equal(outcome.kind, 'failed')
        assert.equal(outcome.stage, 'guard')
    }
})

test('stop and skip are explicit, including empty responses; subsequent stages do not run', async () => {
    const { run } = fixture()
    const stages = ['beforeAction', 'action', 'afterAction']
    for (const stage of stages) {
        for (const control of [stop(''), skip(), stop()]) {
            let outcome
            const cmd = new Command().name('run')
            if (stage === 'beforeAction') cmd.onBeforeAction(() => control)
            cmd.action(() => {
                assert.notEqual(stage, 'beforeAction', 'before-action control must prevent handlers')
                return stage === 'action' ? control : undefined
            })
            if (stage === 'afterAction') cmd.onAfterAction(() => control)
            if (stage !== 'afterAction') cmd.onAfterAction(() => assert.fail('after action should be skipped'))
            cmd.onFinally((_, result) => { outcome = result })
            assert.deepEqual(await run(cmd, '!run'), control.response === '' ? [''] : [])
            assert.equal(outcome.kind, control.kind === 'skip' ? 'skipped' : 'stopped')
            assert.equal(outcome.stage, stage)
        }
    }
    assert.equal(isExecutionControl({ kind: 'stop' }), false)
    assert.ok(Object.isFrozen(stop()))
})

test('hears controls consume only the local candidate and can deliver normal responses', async () => {
    const { run } = fixture()
    const cmd = new Command().name('run').hears(() => stop(['one', 'two']))
        .action(() => assert.fail('consumed')).onFinally(() => assert.fail('not matched'))
    assert.deepEqual(await run(cmd, '!run'), ['one', 'two'])
})

test('parent guards are inherited root-first by nested commands, composition and redirects', async () => {
    const { run } = fixture(), seen = []
    const policy = new Command().guard(ctx => { seen.push('root'); return ctx.sender.isAdmin() || stop('denied') })
    const leaf = new Command().name('leaf').guard(() => { seen.push('leaf'); return true }).action(() => 'leaf')
    const middle = new Command().name('middle').guard(() => { seen.push('middle'); return true }).action(() => {}).mount(leaf)
    const root = new Command().name('root').use(policy).mount(middle)
    const forward = new Command().name('forward').action(ctx => ctx.redirect(leaf))
    for (const [cmd, text] of [[root, '!root middle leaf'], [forward, '!forward'], [leaf, '!leaf']]) {
        assert.deepEqual(await run(cmd, text), ['denied'])
        assert.deepEqual(seen.splice(0), ['root'])
        assert.deepEqual(await run(cmd, text, { admin: true }), ['leaf'])
        assert.deepEqual(seen.splice(0), ['root', 'middle', 'leaf'])
    }
    // Mounted instances cannot be copied to a second parent, even as an extension.
    assert.throws(() => new Command().use(root), /unmounted leaf/)
    assert.throws(() => new Command().use(leaf), /unmounted leaf/)
})

test('resolved authorization is leaf-only and cannot be lost through composition or mounting', async () => {
    const { run } = fixture()
    const protectedCmd = new Command().name('protected').authorize(() => false).action(() => assert.fail('bypass'))
    const child = new Command().name('child').action(() => {})
    assert.throws(() => protectedCmd.mount(child), /leaf/)
    const parent = new Command().name('parent').mount(child)
    assert.throws(() => parent.authorize(() => true), /leaf/)
    assert.throws(() => parent.use(protectedCmd), /leaf/)
    const redirected = new Command().name('redirect').action(ctx => ctx.redirect(protectedCmd))
    assert.deepEqual(await run(redirected, '!redirect'), [])
})

test('redirect cycles and depth are bounded, but parallel sibling redirects are independent', async () => {
    const { run } = fixture(), seen = []
    const a = new Command().name('a'), b = new Command().name('b')
    a.action(ctx => ctx.redirect(b)).onFinally((_, result) => { seen.push(result.kind) })
    b.action(ctx => ctx.redirect(a)).onError((_, err) => { seen.push(err.code) })
    await run(a, '!a')
    assert.deepEqual(seen, ['REDIRECT_CYCLE', 'completed'])
    const chain = Array.from({ length: 33 }, (_, i) => new Command().name(`n${i}`))
    for (let i = 0; i < chain.length - 1; i++) chain[i].action(ctx => ctx.redirect(chain[i + 1])).onError((_, err) => { seen.push(err.code) })
    chain.at(-1).action(() => assert.fail('depth bypass'))
    await run(chain[0], '!n0')
    assert.equal(seen.at(-1), 'REDIRECT_DEPTH')
    const target = new Command().name('target').action(() => 'ok')
    const sibling = new Command().name('sibling').action(async ctx => { await Promise.all([ctx.redirect(target), ctx.redirect(target)]) })
    assert.deepEqual(await run(sibling, '!sibling'), ['ok', 'ok'])
})

test('finalizers run LIFO after errors and denial, even when a finalizer or error hook throws', async () => {
    const { run, errors } = fixture({ allowLoggedErrors: true }), order = []
    const cmd = new Command().name('run').action(() => { throw new Error('action') })
        .onError(() => { order.push('error'); throw new Error('error-hook') })
        .onFinally((_, outcome) => { order.push('first'); assert.equal(outcome.kind, 'failed'); assert.equal(outcome.error.message, 'action') })
        .onFinally(() => { order.push('second'); throw new Error('cleanup') })
    await assert.rejects(run(cmd, '!run'), /error-hook/)
    assert.deepEqual(order, ['error', 'second', 'first'])
    assert.ok(errors[0] instanceof AggregateError)
    assert.equal(errors[0].errors[0].message, 'cleanup')
    const denial = new Command().name('deny').guard(() => false).onFinally((_, result) => { order.push(result.kind) })
    await run(denial, '!deny')
    assert.equal(order.at(-1), 'skipped')
})

test('rate admission is atomic across parallel executions and separate per app', async () => {
    const { run } = fixture()
    let hits = 0
    const cmd = new Command().name('run').rateLimit({ scope: 'sender', limit: 2, duration: 60_000, response: 'limited' })
        .action(async () => { hits++; await Promise.resolve(); return 'ok' })
    const result = (await Promise.all(Array.from({ length: 20 }, () => run(cmd, '!run')))).flat()
    assert.equal(hits, 2)
    assert.equal(result.filter(x => x === 'limited').length, 18)
    assert.deepEqual(await run(cmd, '!run', { id: 'bob' }), ['ok'])
    assert.deepEqual(await fixture().run(cmd, '!run'), ['ok'])
})

test('inherited policies share quota and failed admission does not partially charge another policy', async () => {
    const { run } = fixture()
    const quota = new Command().cooldown({ scope: 'global', duration: 60_000, response: 'parent' })
    const extension = new Command().use(quota)
    const a = new Command().name('a').use(extension).action(() => 'a')
    const b = new Command().name('b').use(extension).action(() => 'b')
    assert.deepEqual(await run(a, '!a'), ['a'])
    assert.deepEqual(await run(b, '!b'), ['parent'])
    const root = new Command().name('root').rateLimit({ scope: 'global', limit: 2, duration: 60_000, response: 'root' })
    const leaf = new Command().name('leaf').cooldown({ scope: 'sender', duration: 60_000, response: 'leaf' }).action(() => 'ok')
    root.mount(leaf)
    assert.deepEqual(await run(root, '!root leaf'), ['ok'])
    assert.deepEqual(await run(root, '!root leaf'), ['leaf'])
    assert.deepEqual(await run(root, '!root leaf', { id: 'bob' }), ['ok'])
    assert.deepEqual(await run(root, '!root leaf', { id: 'charlie' }), ['root'])
})

test('cooldown expires, chat isolation works, active buckets cannot be evicted, and missing identities fail closed', async () => {
    const { run } = fixture()
    // A controllable monotonic clock avoids timing-dependent tests.
    let now = 1000
    const original = Object.getOwnPropertyDescriptor(performance, 'now')
    Object.defineProperty(performance, 'now', { configurable: true, value: () => now })
    try {
        let error
        const cmd = new Command().name('run').cooldown({ scope: 'chat', duration: 1000, maxKeys: 1, response: 'limited' })
            .action(() => 'ok').onError((_, err) => { error = err })
        assert.deepEqual(await run(cmd, '!run'), ['ok'])
        assert.deepEqual(await run(cmd, '!run', { id: 'bob' }), ['limited'])
        assert.deepEqual(await run(cmd, '!run', { chat: 'other' }), [])
        assert.equal(error.code, 'POLICY_CAPACITY')
        assert.deepEqual(await run(cmd, '!run', { chat: '' }), [])
        assert.equal(error.code, 'POLICY_IDENTITY')
        now += 1000
        assert.deepEqual(await run(cmd, '!run', { chat: 'other' }), ['ok'])
    } finally {
        if (original) Object.defineProperty(performance, 'now', original)
        else delete performance.now
    }
})

test('invalid configuration fails at declaration, denied or invalid inputs do not charge limits', async () => {
    const { run } = fixture()
    for (const patch of [{ duration: 0 }, { duration: Infinity }, { limit: 0 }, { scope: 'invalid' }, { maxKeys: 0 }]) {
        assert.throws(() => new Command().rateLimit({ duration: 1000, limit: 1, scope: 'global', ...patch }), err => err.code === 'INVALID_POLICY')
    }
    const cmd = new Command().name('run').guard(ctx => ctx.sender.isAdmin())
        .options({ count: t.int().required() }).cooldown({ duration: 60_000, scope: 'global' })
        .onError(() => {}).action(() => 'ok')
    assert.deepEqual(await run(cmd, '!run --count 1'), [])
    assert.deepEqual(await run(cmd, '!run', { admin: true }), [])
    assert.deepEqual(await run(cmd, '!run --count 1', { admin: true }), ['ok'])
})

test('derive and resolve can explicitly stop without treating control tokens as context extensions', async () => {
    const { run } = fixture()
    for (const stage of ['derive', 'resolve']) {
        let outcome
        const cmd = new Command().name('run')[stage](() => stop('cancelled'))
            .action(() => assert.fail('must not execute'))
            .onFinally((_, result) => { outcome = result })
        assert.deepEqual(await run(cmd, '!run'), ['cancelled'])
        assert.equal(outcome.stage, stage)
        assert.equal(outcome.kind, 'stopped')
    }
})

test('even a thrown value that cannot be stringified is normalized before finalization', async () => {
    const { run } = fixture()
    const thrown = Object.create(null)
    let observed
    const cmd = new Command().name('run').action(() => { throw thrown })
        .onError((_, error) => { assert.equal(error.cause, thrown) })
        .onFinally((_, result) => { observed = result })
    await run(cmd, '!run')
    assert.equal(observed.kind, 'failed')
    assert.ok(observed.error instanceof Error)
})

test('late authorization denial does not consume quota; sender phone aliases share a bucket', async () => {
    const { run } = fixture()
    const cmd = new Command().name('run').arguments({ count: t.int().required() })
        .authorize(ctx => ctx.args.count > 0)
        .cooldown({ scope: 'sender', duration: 60_000, response: 'limited' })
        .action(() => 'ok')
    assert.deepEqual(await run(cmd, '!run 0', { id: 'lid-one', pn: 'phone' }), [])
    assert.deepEqual(await run(cmd, '!run 1', { id: 'lid-one', pn: 'phone' }), ['ok'])
    assert.deepEqual(await run(cmd, '!run 1', { id: 'lid-two', pn: 'phone' }), ['limited'])
})

test('redirected child executions cannot bypass inherited rate limits', async () => {
    const { run } = fixture()
    const target = new Command().name('child').action(() => 'ok')
    const parent = new Command().name('parent').cooldown({ duration: 60_000, scope: 'global', response: 'limited' }).mount(target)
    const forward = new Command().name('forward').action(ctx => ctx.redirect(target))
    assert.deepEqual(await run(parent, '!parent child'), ['ok'])
    assert.deepEqual(await run(forward, '!forward'), ['limited'])
})
