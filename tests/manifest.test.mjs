import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Command, Yabai, YabaiPlugin, t, describeSchemaTree, generateHelp, MANIFEST_VERSION } from '../dist/index.js'

const logger = { info() {}, warn() {}, error() {}, trace() {}, debug() {}, child() { return this } }
const fixture = () => new Yabai({ auth: { get state() { throw new Error('do not read credentials') } }, baileys: () => ({ connection: null, async connect() { throw new Error('do not connect') }, async disconnect() { throw new Error('do not disconnect') } }) }).useLogger(logger).usePrefix('!')
const freezeCheck = value => {
    if (!value || typeof value !== 'object') return
    assert.ok(Object.isFrozen(value)); for (const child of Object.values(value)) freezeCheck(child)
}

test('manifest snapshots are deterministic, deeply frozen, declaration-only and preserve positional order', async () => {
    let starts = 0, called = 0, loads = 0
    const common = new YabaiPlugin({ name: 'common' }).state('secretState', 'DO_NOT_SERIALIZE_STATE').decorate('secretDecorator', { toJSON() { throw new Error('must not serialize') } }).model({ profile: t.object({ name: t.string().required(), token: t.string().default('DO_NOT_SERIALIZE_DEFAULT') }) }).onStart(() => { starts++ })
    const load = async () => { loads++; return common }
    const app = fixture().use(new YabaiPlugin({ name: 'a' }).use(load)).use(new YabaiPlugin({ name: 'b' }).use(load))
        .extend(seed => seed.macro({ flag: () => ({ requires: 'groupMetadata' }) }))
        .command('show', seed => seed.configure({ flag: true }).arguments({ z: t.string().required(), a: 'profile' }).options({ n: t.int().alias('n').default(7) }).action(() => { called++; return 'DO_NOT_SERIALIZE_ACTION' }))
        .onApplicationStart(() => { starts++ }).compile().prism().scheduler({ limit: 8, maxQueue: 32 })
    const [m, second] = await Promise.all([app.getManifest(), app.getManifest()])
    assert.deepEqual(m, second); assert.equal(JSON.stringify(m), JSON.stringify(second)); freezeCheck(m)
    assert.equal(m.manifestVersion, MANIFEST_VERSION); assert.equal(m.frameworkVersion, '1.18.2'); assert.equal(app.applicationPhase, 'prepared')
    assert.equal(starts, 0); assert.equal(called, 0); assert.equal(loads, 1)
    assert.deepEqual(m.plugins.map(p => [p.name, p.dependencies]), [['common', []], ['a', ['common']], ['b', ['common']]])
    assert.deepEqual(m.commands[0].arguments.map(f => f.name), ['z', 'a'])
    assert.deepEqual(m.models[0].schema.children.map(f => f.name), ['name', 'token'])
    assert.deepEqual(m.commands[0].appliedMacros, ['flag']); assert.equal(m.commands[0].context.requirement, 'groupMetadata')
    assert.equal(m.scheduler.limit, 8); assert.equal(m.contextMode, 'prism'); assert.equal(m.executionMode, 'compiled')
    assert.doesNotMatch(JSON.stringify(m), /DO_NOT_SERIALIZE|secretState|secretDecorator/)
})

test('recursive schemas retain nested shape through fluent clones without reading getters or executing validators', () => {
    let invoked = 0
    const shape = { field: t.array(t.union(t.string(), t.object({ amount: t.int().required() }))).required() }
    const schema = t.json(t.object(shape).refine(() => { invoked++; return true })).description('payload').optional()
    shape.field = t.boolean()
    const tree = describeSchemaTree(schema)
    assert.equal(tree.type, 'json'); assert.equal(tree.description, 'payload')
    const array = tree.children[0].schema.children[0].schema
    assert.equal(array.type, 'array'); assert.equal(array.presence, 'required')
    assert.equal(array.children[0].schema.children[1].schema.children[0].schema.type, 'integer')
    const opaque = { get type() { invoked++; throw new Error('getter') }, get meta() { invoked++; throw new Error('getter') } }
    assert.equal(describeSchemaTree(opaque).opaque, true)
    assert.equal(invoked, 0); freezeCheck(tree)
    const complex = t.intersect(t.record(t.nullable(t.int())), t.record(t.transformAsync(t.string(), async x => x))).required()
    assert.equal(describeSchemaTree(complex).children[1].schema.children[0].schema.children[0].schema.type, 'string')
    assert.equal(describeSchemaTree(t.tuple(t.string(), t.boolean())).children.length, 2)
    assert.equal(describeSchemaTree(t.custom(() => { throw new Error('must not call') })).opaque, true)
})

test('manifest includes inherited policies, nested paths, parser modes and execution stages without compiling', async () => {
    const app = fixture().usePrefix(['!', '!!'])
    const root = new Command().name('tools').as('global').prefix('$').guard(() => true)
        .rateLimit({ scope: 'global', duration: 100, limit: 3, response: 'PRIVATE_POLICY_RESPONSE' })
        .concurrency({ scope: 'chat', limit: 1 }).timeout(2000)
        .mount(child => child.name('echo').arguments({ query: t.rest().required() }).options({ loud: t.boolean().alias('l') }).timeout(1000).parser({ duplicateScalars: 'error' }).action('ok'))
    app.register(root)
    const child = root.getSubcommands().echo
    const initialRevision = child.getExecutionPlanInfo().revision
    const manifest = await app.getManifest(), entry = manifest.commands[1]
    assert.deepEqual(entry.path, ['tools', 'echo']); assert.deepEqual(entry.prefixes, ['$'])
    assert.equal(entry.policies.timeoutMs, 1000); assert.equal(entry.policies.rateLimits[0].limit, 3); assert.equal(entry.policies.concurrency[0].scope, 'chat')
    assert.deepEqual(entry.execution.stages, child.getExecutionPlanInfo().stages); assert.equal(child.getExecutionPlanInfo().revision, initialRevision)
    assert.equal(entry.execution.guards, 1); assert.equal(entry.parser.duplicateScalars, 'error')
    assert.doesNotMatch(JSON.stringify(manifest), /PRIVATE_POLICY_RESPONSE/)
    assert.equal(await app.getHelp(), '')
    assert.match(await app.getHelp({ includeRestricted: true }), /\$tools echo <query\.\.\.:rest> \[--loud\] \(restricted\)/)
})

test('help omits hidden, guarded, scope-incompatible, regex/custom and actionless routes', async () => {
    const app = fixture()
    app.register(new Command().name('ping').alias('p').description('Ping\x1b[31m').action('pong'))
    app.register(new Command().name('admin').guard(() => true).action('secret'))
    app.register(new Command().name('group').scope('group').action('group'))
    app.register(new Command().name('hidden').setHidden(true).action('hidden'))
    app.register(new Command().name('regex').action('regex'))
    app.commands.get('regex').cmd.meta.pattern = /anything/
    app.register(new Command().name('empty'))
    const m = await app.getManifest(), help = generateHelp(m)
    assert.match(help, /!ping/); assert.match(help, /Aliases: p/); assert.doesNotMatch(help, /\x1b|admin|group|hidden|regex|empty/)
    assert.match(await app.getHelp({ scope: 'group', includeRestricted: true }), /!admin \(restricted\)/)
    assert.match(await app.getHelp({ scope: 'group' }), /!group/)
    assert.doesNotMatch(await app.getHelp({ includeRestricted: true }), /hidden/)
})

test('standalone metadata edits produce a new snapshot, including renamed routes and explicit empty prefixes', async () => {
    const app = fixture(), command = new Command().name('old').action('ok')
    app.register(command)
    const before = await app.getManifest()
    command.name('new').prefix(false).description('Changed')
    const after = await app.getManifest()
    assert.deepEqual(before.commands[0].path, ['old']); assert.deepEqual(after.commands[0].path, ['new']); assert.deepEqual(after.commands[0].prefixes, [''])
    assert.match(await app.getHelp(), /^new/)
    assert.notEqual(before, after)
})

test('managed invalid declarations fail rather than publishing partial manifest; foreign registry entries are excluded', async () => {
    const invalid = fixture().use(new YabaiPlugin({ name: 'x' })).use(new YabaiPlugin({ name: 'x' }))
    await assert.rejects(invalid.getManifest(), { code: 'PLUGIN_CONFLICT' })
    const managed = fixture().command('ok', seed => seed.action('ok'))
    await managed.getManifest()
    managed.commands.set('foreign', { cmd: new Command().name('foreign').action('foreign') })
    assert.deepEqual((await managed.getManifest()).commands.map(c => c.name), ['ok'])
})
