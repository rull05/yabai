import { fixtureTransport } from './helpers/transport.mjs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { t, ValidationError, validateOptionAsync } from '../packages/yabai/dist/options.js'
import { Command, Yabai, YabaiPlugin } from 'yabai'

const logger = { info() {}, warn() {}, error() {}, trace() {}, debug() {}, child() { return this } }
const conn = { logger }
const msg = text => ({ text, kind: 'private', mentions: [], quoted: null, clone(overrides = {}) { return { ...this, ...overrides } } })
const run = (cmd, text) => cmd.handle({}, msg(text), conn, '!')
const appFixture = () => new Yabai({ transport: fixtureTransport({ async connect() {}, async disconnect() {} }) }).useLogger(logger).usePrefix('!')
const send = (app, text) => app.handle({ key: { remoteJid: '12345@s.whatsapp.net', id: 'test' }, message: { conversation: text } }, conn)
const errorPath = (schema, input) => schema.safeParse(input).errors.map(e => e.path)

test('structured object, array and tuple validate nested values and report full paths', () => {
    const schema = t.object({
        users: t.array(t.object({ id: t.int().required(), name: t.string().required() }).required()).required(),
        pair: t.tuple(t.boolean().required(), t.literal('x', 'y').required()).required(),
        active: t.boolean().default(false),
    }).required()
    const result = schema.parse({ users: [{ id: '42', name: 'Ada' }], pair: ['yes', 'x'] })
    assert.equal(Object.getPrototypeOf(result), null)
    assert.deepEqual({ ...result.users[0] }, { id: 42, name: 'Ada' })
    assert.deepEqual(result.pair, [true, 'x'])
    assert.equal(result.active, false)
    assert.deepEqual(errorPath(schema, { users: [{ id: 'bad' }], pair: ['maybe', 'z'] }), [['users','0','id'], ['users','0','name'], ['pair','0'], ['pair','1']])
    assert.deepEqual(errorPath(schema, { unexpected: 1 }), [['unexpected']])
    assert.throws(() => schema.parse(undefined), ValidationError)
})

test('object shape is snapshotted, unsafe fields and accessors are rejected without invoking getters', () => {
    const shape = { id: t.int().required() }
    const schema = t.object(shape).required()
    shape.id = t.string().required()
    assert.equal(schema.parse({ id: 3 }).id, 3)
    const malicious = JSON.parse('{"__proto__":{"polluted":true}}')
    assert.equal(t.record(t.string()).safeParse(malicious).success, false)
    assert.equal(schema.safeParse(Object.create({ id: 3 })).success, false)
    const getter = { get id() { throw new Error('getter invoked') } }
    assert.equal(schema.safeParse(getter).success, false)
    assert.throws(() => t.object(getter), TypeError)
    assert.equal({}.polluted, undefined)
    assert.equal(t.array(t.int()).safeParse(Array(3)).success, false)
    assert.equal(t.array(t.int()).safeParse(Array(10001).fill(1)).success, false)
})

test('records, unions, intersections and nullable schemas preserve validation semantics', () => {
    const record = t.record(t.int().required()).required()
    assert.deepEqual({ ...record.parse({ a: '1', b: 2 }) }, { a: 1, b: 2 })
    assert.deepEqual(errorPath(record, { a: 'bad' }), [['a']])
    const choice = t.union(t.literal('auto').required(), t.int().required()).required()
    assert.equal(choice.parse('auto'), 'auto')
    assert.equal(choice.parse('42'), 42)
    assert.equal(choice.safeParse('unknown').success, false)
    const bounded = t.intersect(t.int().min(1).required(), t.int().max(10).required()).required()
    assert.equal(bounded.parse('5'), 5)
    assert.equal(bounded.safeParse('20').success, false)
    const conflict = t.intersect(t.string().required(), t.transform(t.string().required(), s => s.toUpperCase())).required()
    assert.equal(conflict.safeParse('abc').errors[0].code, 'intersection')
    const merged = t.intersect(t.transform(t.string().required(), a => ({ a })), t.transform(t.string().required(), b => ({ b }))).required()
    assert.deepEqual({ ...merged.parse('x') }, { a: 'x', b: 'x' })
    const nullable = t.nullable(t.string().required())
    assert.equal(nullable.parse(null), null)
    assert.equal(nullable.optional().parse(undefined), undefined)
    assert.equal(nullable.default(null).parse(undefined), null)
    assert.equal(nullable.safeParse(undefined).success, false)
})

test('defaults are validated and structured outputs are fresh; error mapping includes missing input', () => {
    const schema = t.array(t.int().min(1).required()).default(['1', 2])
    const first = schema.parse(undefined)
    first.push(3)
    assert.deepEqual(schema.parse(undefined), [1, 2])
    assert.equal(schema.default([0]).safeParse(undefined).success, false)
    assert.equal(schema.required().safeParse(undefined).success, false)
    assert.equal(schema.optional().parse(undefined), undefined)
    assert.equal(schema.required().error(m => `custom: ${m}`).safeParse(undefined).errors[0].message, 'custom: Value is required')
    assert.ok(Object.isFrozen(schema) && Object.isFrozen(schema.meta))
})

test('transforms preserve presence, validate raw defaults, and keep contextual users', () => {
    const schema = t.transform(t.int().min(1).default(2), n => `#${n}`)
    assert.equal(schema.parse(undefined), '#2')
    assert.equal(schema.default('5').parse(undefined), '#5')
    assert.equal(schema.default('bad').safeParse(undefined).success, false)
    assert.equal(schema.optional().parse(undefined), undefined)
    assert.equal(schema.required().safeParse(undefined).success, false)
    const sender = { lid: '123@lid' }
    const user = t.transform(t.user().fromContext().required(), u => u.lid)
    assert.equal(user.parse(undefined, { context: { mentions: [sender] } }), sender.lid)
    assert.equal(user.optional().parse(undefined, { context: { mentions: [] } }), undefined)
    assert.equal(user.safeParse(undefined).success, false)
    assert.throws(() => t.transform(t.int(), async n => n).parse(1), /transformAsync/)
})

test('JSON, duration and date adapters validate exact input grammar', () => {
    const schema = t.json(t.object({ count: t.int().required() }).required())
    assert.equal(schema.parse('{"count":"12"}').count, 12)
    assert.deepEqual(errorPath(schema, '{"count":"invalid"}'), [['count']])
    assert.equal(schema.safeParse('{').errors[0].code, 'json')
    assert.equal(schema.safeParse(' '.repeat(1000001)).success, false)
    assert.equal(t.duration().parse('5m'), 300000)
    assert.equal(t.duration().parse('1w'), 604800000)
    assert.equal(t.duration().safeParse('99999999999999999999w').success, false)
    assert.equal(t.duration().safeParse('-1s').success, false)
    assert.equal(t.date().parse('2024-02-29').toISOString(), '2024-02-29T00:00:00.000Z')
    assert.equal(t.date().parse('2024-02-29T00:00:00.1Z').toISOString(), '2024-02-29T00:00:00.100Z')
    assert.equal(t.date().safeParse('2023-02-29').success, false)
    assert.equal(t.date().safeParse('2024-01-01T24:00:00Z').success, false)
})

test('async refinements are explicit, nested and deterministic; programming errors remain visible', async () => {
    const calls = []
    const checked = t.refineAsync(t.int().required(), async n => { calls.push(n); return n % 2 === 0 }, 'Even required')
    const schema = t.array(checked).required()
    assert.throws(() => schema.safeParse([2]), /Asynchronous schema/)
    assert.deepEqual(calls, [])
    const result = await schema.safeParseAsync([2, 3, 4, 5])
    assert.deepEqual(calls, [2,3,4,5])
    assert.deepEqual(result.errors.map(e => e.path), [['1'], ['3']])
    assert.deepEqual(await schema.parseAsync([2,4]), [2,4])
    const asyncTransform = t.transformAsync(t.int().required(), async n => ({ doubled: n * 2 }))
    assert.deepEqual(await asyncTransform.parseAsync('3'), { doubled: 6 })
    assert.equal((await validateOptionAsync(checked, '3')).success, false)
    await assert.rejects(t.refineAsync(t.int(), async () => { throw new Error('bug') }).safeParseAsync(2), /bug/)
})

test('Standard Schema v1 bridge awaits external validation, preserves output and maps issue paths', async () => {
    const external = { '~standard': { version: 1, vendor: 'fixture', async validate(value) {
        return value === 'ok' ? { value: { accepted: true } } : { issues: [{ message: 'Bad', path: ['payload', { key: 2 }] }] }
    } } }
    const schema = t.standard(external).required()
    assert.throws(() => schema.parse('ok'), /parseAsync/)
    assert.deepEqual(await schema.parseAsync('ok'), { accepted: true })
    const nested = t.object({ value: schema }).required()
    assert.deepEqual((await nested.safeParseAsync({ value: 'bad' })).errors[0].path, ['value','payload','2'])
    assert.throws(() => t.standard({ '~standard': { version: 2 } }), TypeError)
    const syncExternal = t.standard({ '~standard': { version: 1, vendor: 'fixture', validate: value => ({ value }) } })
    assert.equal(await syncExternal.parseAsync('hello'), 'hello')
})

test('custom decoders return structured results and ValidationError failures', async () => {
    const custom = t.custom(value => typeof value === 'string' ? { success: true, value: value.length, errors: [] } : { success: false, errors: [{ code: 'custom', message: 'Expected string', path: [] }] }).required()
    assert.equal(custom.parse('abc'), 3)
    assert.equal(custom.safeParse(3).success, false)
    const customAsync = t.customAsync(async () => { throw new ValidationError('Invalid', [{ code: 'custom', message: 'Invalid', path: ['x'] }]) }).required()
    assert.deepEqual((await customAsync.safeParseAsync('x')).errors[0].path, ['x'])
})

test('named models resolve once, reject conflicts atomically and retain flag aliases', async () => {
    const cmd = new Command().name('run').model({ 'app.limit': t.int().alias('l').default(2) })
    assert.throws(() => cmd.model({ next: t.string(), 'app.limit': t.int() }), /Duplicate model/)
    assert.deepEqual(cmd.getModelNames(), ['app.limit'])
    assert.throws(() => cmd.options({ good: 'app.limit', bad: 'missing' }), /Unknown model/)
    assert.equal(cmd.meta.options.size, 0)
    assert.throws(() => cmd.use(new Command().model({ 'app.limit': t.int() })), /Duplicate model/)
    const values = []
    cmd.options({ count: 'app.limit' }).action(ctx => { values.push(ctx.options.count) })
    await run(cmd, '!run -l 8')
    await run(cmd, '!run')
    assert.deepEqual(values, [8,2])
})

test('model visibility follows scope snapshots and named schemas validate in composed commands', async () => {
    let count = 0
    const root = new Command().name('root').as('global').model({ count: t.int().required() })
        .mount(child => child.name('child').mount(leaf => leaf.name('leaf').arguments({ value: 'count' }).action(ctx => { count = ctx.args.value })))
    await run(root, '!root child leaf 9')
    assert.equal(count, 9)
    assert.throws(() => root.model({ another: t.int() }), /before mounting/)
    const scoped = new Command().as('scoped').model({ one: t.int() }).mount(child => child.name('child').mount(leaf => leaf.name('leaf').action('ok')))
    assert.deepEqual(scoped.getSubcommands().child.getModelNames(), ['one'])
    assert.deepEqual(scoped.getSubcommands().child.getSubcommands().leaf.getModelNames(), [])
    const local = new Command().model({ one: t.int() }).mount(child => child.name('child').action('ok'))
    assert.deepEqual(local.getSubcommands().child.getModelNames(), [])
})

test('application model plugins deduplicate dependencies, snapshot declarations, and infer async field behavior', async () => {
    const fields = { count: t.refineAsync(t.int().required(), async n => n > 0), payload: t.json(t.object({ x: t.int().required() }).required()) }
    const models = new YabaiPlugin({ name: 'models' }).model(fields)
    fields.count = t.string().required()
    const first = new YabaiPlugin({ name: 'first' }).use(models)
    const values = [], errors = []
    const second = new YabaiPlugin({ name: 'second' }).use(models).command('run', seed => seed.options({ count: 'count', payload: 'payload' }).onError((_, e) => { errors.push(e) }).action(ctx => { values.push([ctx.options.count, ctx.options.payload.x]) }))
    const app = appFixture().use(first).use(second).model({ mode: t.literal('a','b').default('a') }).command('mode', seed => seed.arguments({ mode: 'mode' }).action(ctx => { values.push(ctx.args.mode) }))
    await app.run()
    try {
        await send(app, '!run --count 2 --payload={"x":"3"}')
        await send(app, '!run --count -2 --payload={"x":"bad"}')
        await send(app, '!mode')
        assert.deepEqual(values, [[2,3], 'a'])
        assert.equal(errors.length, 1)
        assert.deepEqual(errors[0].errors.map(e => e.path), [['options','count'],['options','payload','x']])
        assert.deepEqual(app.pluginNames, ['models','first','second'])
    } finally { await app.stop() }
    const conflict = appFixture().use(models).use(new YabaiPlugin({ name: 'conflict' }).model({ count: t.int() }))
    await assert.rejects(conflict.prepare(), /Duplicate model/)
    assert.equal(conflict.commands.size, 0)
})

test('macros resolve named model effects in the receiving command before commit', async () => {
    const extension = new Command().model({ limit: t.int().default(7) }).macro({ quota: () => ({ options: { limit: 'limit' } }) })
    let count = 0
    const command = new Command().name('run').use(extension).configure({ quota: true }).action(ctx => { count = ctx.options.limit })
    await run(command, '!run')
    assert.equal(count, 7)
    const broken = new Command().macro({ invalid: () => ({ state: { x: 1 }, options: { count: 'missing' } }) })
    assert.throws(() => broken.configure({ invalid: true }), /Unknown model/)
    assert.deepEqual(broken.getAppliedMacroNames(), [])
    assert.equal(broken.store.x, undefined)
})

test('schema descriptions expose kind and presence without defaults or callbacks; async API works for scalars', async () => {
    const model = t.json(t.object({ token: t.string() })).default('{"token":"secret"}').description('JSON payload')
    const command = new Command().model({ payload: model, count: t.int().default(1) })
    const info = command.getModelDescriptions()
    assert.deepEqual(info.payload, { type: 'json', presence: 'default', async: false, description: 'JSON payload' })
    assert.equal(JSON.stringify(info).includes('secret'), false)
    assert.ok(Object.isFrozen(info) && Object.isFrozen(info.payload))
    assert.equal(await t.int().required().parseAsync('2'), 2)
    assert.throws(() => t.string().refine(async () => { throw new Error('unexpected') }).safeParse('x'), /refineAsync/)
})
