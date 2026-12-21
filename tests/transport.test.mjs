import assert from 'node:assert/strict'
import { test } from 'node:test'
import { spawnSync } from 'node:child_process'
import { Command, Yabai, YabaiPlugin, t, TransportUnsupportedError, MemoryConversationStore } from 'yabai/core'

const bot = { id: '9@lid', phone: '900@s.whatsapp.net' }
const alice = { id: '1@lid', phone: '100@s.whatsapp.net' }
const bob = { id: '2@lid', phone: '200@s.whatsapp.net' }
const group = '123@g.us'
const logger = { level: 'silent', child() { return this }, trace() {}, debug() {}, info() {}, warn() {}, error() {} }
const tick = () => new Promise(resolve => setImmediate(resolve))
let sequence = 0
const msg = (text, sender = alice, chatId = sender.id, id = `in-${++sequence}`) => ({ id, chatId, sender, text })
function fixture(overrides = {}) {
    const sent = [], inputs = [], operations = []
    let starts = 0, stops = 0, fetches = 0, role = 'admin'
    const metadata = () => ({ id: group, subject: 'Group', participants: [{ ...bot, role: 'admin' }, { ...alice, role }, { ...bob, role: 'member' }] })
    const adapter = {
        name: 'test-transport', identity: bot,
        async start(ingress) { starts++; inputs.push(ingress) },
        async stop() { stops++ },
        async sendText(message) { sent.push(message); return { id: `out-${sent.length}` } },
        async groupMetadata() { fetches++; return metadata() },
        async groupParticipantsUpdate(jid, participants, action) { operations.push([jid, participants, action]) },
        ...overrides,
    }
    const app = new Yabai({ transport: adapter }).useLogger(logger).usePrefix('!')
    return { app, adapter, sent, inputs, operations, metadata, get ingress() { return inputs.at(-1) }, get starts() { return starts }, get stops() { return stops }, get fetches() { return fetches }, setRole(value) { role = value } }
}

for (const mode of ['dynamic', 'compiled']) test(`${mode}: normalized messages use ordinary routing, schemas, replies and workflow identity`, async () => {
    const f = fixture(), storage = new MemoryConversationStore(), events = []
    f.app.useExecutionMode(mode).prism().scheduler({ limit: 2 }).useConversationStore(storage, 'test')
        .use(new YabaiPlugin({ name: 'test-plugin' }).onStart(() => { events.push('start') }).onStop(() => { events.push('stop') }))
        .command('echo', c => c.arguments({ text: t.rest().required() }).action(({ args }) => args.text))
        .command('flow', c => c.action(async ({ conversation }) => { const flow = conversation.workflow('one'); await flow.read(); return 'read' }))
    const manifest = await f.app.getManifest()
    assert.equal(f.starts, 0); assert.deepEqual(events, [])
    assert.deepEqual(manifest.transport, { name: 'test-transport', capabilities: ['text', 'groupMetadata', 'groupParticipants'] })
    assert.ok(Object.isFrozen(manifest.transport.capabilities))
    assert.doesNotMatch(JSON.stringify(manifest.transport), /900|9@lid/)
    await f.app.run()
    await f.ingress.receive(msg('!echo hello world', alice, alice.id, 'message-1'))
    assert.deepEqual(f.sent[0], { chatId: alice.id, text: 'hello world', quoteId: 'message-1' })
    await f.ingress.receive(msg('!flow', alice, alice.phone))
    assert.equal(f.sent[1].text, 'read')
    assert.equal(f.fetches, 0)
    await f.app.stop(); assert.deepEqual(events, ['start', 'stop']); assert.equal(f.stops, 1)
})

test('Prism skips unnecessary metadata; group policy fails closed after invalidation; moderation is forwarded', async () => {
    const f = fixture(); f.app.prism().compile()
    f.app.register(new Command().name('ping').action('pong'))
        .register(new Command().name('admin').guard(({ sender }) => sender.isAdmin()).action('allowed'))
        .register(new Command().name('kick').guard(({ sender }) => sender.isAdmin()).action(async ({ chat }) => String(await chat.kick(bob.id))))
    await f.app.run()
    await f.ingress.receive(msg('hello', alice, group)); await f.ingress.receive(msg('!ping', alice, group))
    assert.equal(f.fetches, 0); assert.equal(f.sent.at(-1).text, 'pong')
    await f.ingress.receive(msg('!admin', alice, group)); assert.equal(f.fetches, 1); assert.equal(f.sent.at(-1).text, 'allowed')
    await f.ingress.receive(msg('!kick', alice, group)); assert.deepEqual(f.operations, [[group, [bob.id], 'remove']]); assert.equal(f.sent.at(-1).text, 'true')
    f.setRole('member'); f.ingress.invalidateGroup(group)
    const before = f.sent.length
    await f.ingress.receive(msg('!admin', alice, group)); assert.equal(f.fetches, 2); assert.equal(f.sent.length, before)
    await f.app.stop()
})

test('invalidated in-flight group results cannot repopulate the permission cache', async () => {
    let resolveOld, calls = 0
    const f = fixture({ async groupMetadata() { if (++calls === 1) return new Promise(resolve => { resolveOld = resolve }); return f.metadata() } })
    f.app.prism().register(new Command().name('admin').guard(({ sender }) => sender.isAdmin()).action('allowed'))
    await f.app.run()
    const old = f.ingress.receive(msg('!admin', alice, group)); await tick(); assert.equal(calls, 1)
    const snapshot = f.metadata(); f.setRole('member'); f.ingress.invalidateGroup(group)
    await f.ingress.receive(msg('!admin', alice, group)); resolveOld(snapshot); await old
    await f.ingress.receive(msg('!admin', alice, group))
    assert.equal(f.sent.length, 0); assert.equal(calls, 2)
    await f.app.stop()
})

test('malformed identities, duplicate group aliases and unsupported operations never fabricate permissions or sends', async () => {
    const f = fixture({ groupMetadata: async () => ({ id: group, subject: 'Bad', participants: [{ ...bot, role: 'admin' }, { ...alice, role: 'admin' }, { id: alice.phone, role: 'member' }] }) })
    let actions = 0, error
    f.app.prism().register(new Command().name('admin').guard(({ sender }) => sender.isAdmin()).action(() => { actions++; return 'allowed' }))
        .register(new Command().name('media').action(async ctx => { try { await ctx.send({ image: Buffer.from('x') }) } catch (err) { error = err } }))
    await f.app.run()
    await assert.rejects(f.ingress.receive(msg('!admin', { id: 'not-a-jid' }, group)), /Invalid transport identity/)
    await assert.rejects(f.ingress.receive(msg('!admin', alice, bob.id)), /disagree/)
    await assert.rejects(f.ingress.receive(msg('!admin', { id: '100@s.whatsapp.net', phone: '200@s.whatsapp.net' }, group)), /Invalid transport identity/)
    await f.ingress.receive(msg('!admin', alice, group)); assert.equal(actions, 0)
    await f.ingress.receive(msg('!media')); assert.ok(error instanceof TransportUnsupportedError); assert.equal(f.sent.length, 0)
    await f.app.stop()
})

test('text-only adapter supports basic group commands but denies protected hydration', async () => {
    const f = fixture({ groupMetadata: undefined, groupParticipantsUpdate: undefined })
    f.app.prism().register(new Command().name('ping').action('pong'))
        .register(new Command().name('admin').guard(({ sender }) => sender.isAdmin()).action('allowed'))
    await f.app.run(); await f.ingress.receive(msg('!ping', alice, group)); await f.ingress.receive(msg('!admin', alice, group))
    assert.deepEqual(f.sent.map(x => x.text), ['pong']); assert.deepEqual(f.app.transportInfo.capabilities, ['text'])
    assert.throws(() => f.app.usePairing({}), TransportUnsupportedError)
    assert.throws(() => f.app.authState, TransportUnsupportedError)
    await f.app.stop()
})

test('collector answers within a batch bypass blocked admission; reaction target and membership events remain isolated', async () => {
    const f = fixture(), seen = [], memberships = []
    f.app.prism().scheduler({ limit: 1 }).register(new Command().name('ask').requires('basic').action(async ({ conversation }) => { seen.push(await conversation.waitFor({ filter: text => text === 'yes', timeout: 500 })) }))
        .register(new Command().name('next').requires('basic').action(() => { seen.push('next') }))
        .register(new Command().name('vote').requires('basic').action(async ({ conversation }) => { seen.push(await conversation.waitForReaction('target', { timeout: 500 })) }))
    f.app.on('group.join', event => memberships.push(event))
    await f.app.run()
    await f.ingress.receiveBatch([msg('!ask', alice, group), msg('!next', alice, group), msg('yes', alice, group)])
    assert.deepEqual(seen, ['yes','next'])
    const waiting = f.ingress.receive(msg('!vote', alice, group)); await tick()
    f.ingress.reaction({ ...msg('bad', bob, group), targetId: 'target' })
    f.ingress.reaction({ ...msg('bad', alice, group), targetId: 'other' })
    f.ingress.reaction({ ...msg('yes', alice, group), targetId: 'target' }); await waiting
    assert.deepEqual(seen, ['yes','next','yes'])
    f.ingress.membership(group, 'add', [bob.id]); assert.deepEqual(memberships, [{ chatId: group, participantIds: [bob.id] }])
    await f.app.stop()
})

test('adapter generations ignore stale ingress, serialize start and stop, and clear metadata on restart', async () => {
    const f = fixture(); f.app.prism().register(new Command().name('admin').guard(({ sender }) => sender.isAdmin()).action('allowed'))
    await Promise.all([f.app.run(), f.app.run()]); assert.equal(f.starts, 1)
    const old = f.ingress; await old.receive(msg('!admin', alice, group)); assert.equal(f.fetches, 1)
    await Promise.all([f.app.stop(), f.app.stop()]); assert.equal(f.stops, 1)
    await old.receive(msg('!admin', alice, group)); assert.equal(f.sent.length, 1)
    f.setRole('member'); await f.app.run(); await old.receive(msg('!admin', alice, group)); await f.ingress.receive(msg('!admin', alice, group)); assert.equal(f.fetches, 2); assert.equal(f.sent.length, 1)
    await f.app.stop()
})

test('startup rollback and failed shutdown cannot create a second live adapter', async () => {
    let starts = 0, stops = 0, failStart = true, failStop = true
    const f = fixture({ async start() { starts++; if (failStart) throw new Error('start') }, async stop() { stops++; if (failStop) throw new Error('stop') } })
    await assert.rejects(f.app.run(), /rollback failed/); assert.equal(starts, 1); assert.equal(stops, 1)
    await assert.rejects(f.app.run(), /cleanup/); assert.equal(starts, 1)
    failStop = false; await f.app.stop(); failStart = false; await f.app.run(); assert.equal(starts, 2)
    await f.app.stop()
})

test('portable package entry runs with Baileys import explicitly forbidden', () => {
    const script = `import { register } from 'node:module'; register('data:text/javascript,' + encodeURIComponent("export async function resolve(s,c,n){ if(s==='baileys'||s.startsWith('baileys/')) throw new Error('Baileys forbidden'); return n(s,c) }")); const {Yabai,Command}=await import('yabai/core'); let ingress, output; const app=new Yabai({transport:{name:'isolated',identity:{id:'9@lid'},async start(i){ingress=i},async stop(){},async sendText(t){output=t.text;return{id:'out'}}}}).usePrefix('!').prism().compile().register(new Command().name('ping').action('pong')); await app.run(); await ingress.receive({id:'in',chatId:'1@lid',sender:{id:'1@lid'},text:'!ping'}); await app.stop(); if(output!=='pong')throw new Error('bad reply');`
    const child = spawnSync(process.execPath, ['--input-type=module', '--eval', script], { encoding: 'utf8', timeout: 15000 })
    assert.equal(child.status, 0, child.stderr || child.error?.message)
})

test('conflicting LID and phone aliases cannot borrow a different group participant role', async () => {
    const f = fixture(); f.app.prism().register(new Command().name('admin').guard(({ sender }) => sender.isAdmin()).action('allowed'))
    await f.app.run()
    await f.ingress.receive(msg('!admin', { id: '3@lid', phone: alice.phone }, group))
    await f.ingress.receive(msg('!admin', { id: bob.id, phone: alice.phone }, group))
    assert.equal(f.sent.length, 0)
    await f.ingress.receive(msg('!admin', alice, group)); assert.equal(f.sent.length, 1)
    await f.app.stop()
})

test('stop while startup is pending invalidates ingress and cannot publish a stale connection', async () => {
    let ingress, finish, stops = 0
    const f = fixture({ async start(value) { ingress = value; await new Promise(resolve => { finish = resolve }) }, async stop() { stops++ } })
    f.app.register(new Command().name('ping').action('pong'))
    const starting = f.app.run(); await tick(); assert.ok(finish)
    const stopping = f.app.stop(); await tick(); finish()
    await Promise.all([starting, stopping]); assert.equal(stops, 1); assert.equal(f.app.baileys.connection, null)
    await ingress.receive(msg('!ping')); assert.equal(f.sent.length, 0)
})
