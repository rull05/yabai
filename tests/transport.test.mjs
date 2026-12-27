import assert from 'node:assert/strict'
import { test } from 'node:test'
import { spawnSync } from 'node:child_process'
import { Command, Yabai, YabaiPlugin, t, IngressBatchLimitError, TransportUnsupportedError, MemoryConversationStore } from 'yabai'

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
    assert.equal('usePairing' in f.app, false)
    assert.equal('authState' in f.app, false)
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
    const script = `import { register } from 'node:module'; register('data:text/javascript,' + encodeURIComponent("export async function resolve(s,c,n){ if(['baileys','zapo-js','@yabaijs/baileys-adapter','@yabaijs/zapo-adapter'].some(x=>s===x||s.startsWith(x+'/'))) throw new Error('Native SDK forbidden'); return n(s,c) }")); const {Yabai,Command}=await import('yabai'); let ingress, output; const app=new Yabai({transport:{name:'isolated',identity:{id:'9@lid'},async start(i){ingress=i},async stop(){},async sendText(t){output=t.text;return{id:'out'}}}}).usePrefix('!').prism().compile().register(new Command().name('ping').action('pong')); await app.run(); await ingress.receive({id:'in',chatId:'1@lid',sender:{id:'1@lid'},text:'!ping'}); await app.stop(); if(output!=='pong')throw new Error('bad reply');`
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
    await Promise.all([starting, stopping]); assert.equal(stops, 1); assert.equal(f.app.connection.connection, null)
    await ingress.receive(msg('!ping')); assert.equal(f.sent.length, 0)
})

test('normalized quoted media, mentions and selections use the same command and collector paths', async () => {
    const { Readable } = await import('node:stream')
    const { text } = await import('node:stream/consumers')
    const downloads = [], seen = []
    const f = fixture({
        async downloadMedia(request) {
            downloads.push(request)
            return request.mode === 'buffer' ? Buffer.from('data') : Readable.from(['data'])
        },
    })
    let saved
    f.app.prism().compile()
        .register(new Command().name('inspect').action(async ctx => {
            saved = ctx.quoted
            seen.push([ctx.mentions[0].lid, saved.sender.lid, saved.type, saved.text, saved.mimetype, saved.media.fileName, saved.isDownloadable()])
            seen.push(String(await saved.download()), await text(await saved.download('stream')))
        }))
        .register(new Command().name('choose').requires('basic').action(async ({ conversation }) => {
            seen.push(await conversation.waitFor({ timeout: 500 }))
        }))
    await f.app.run()
    try {
        await f.ingress.receive({ ...msg('!inspect', alice, group), mentions: [bob.id],
            quoted: { id: 'quoted', sender: bob, text: 'caption', media: { id: 'blob', kind: 'document', mimetype: 'text/plain', fileName: 'hello.txt' } },
        })
        await f.ingress.receiveBatch([msg('!choose', alice, group), { ...msg('', alice, group), selection: { kind: 'button', id: 'yes' } }])
        assert.deepEqual(seen, [[bob.id, bob.id, 'documentMessage', 'caption', 'text/plain', 'hello.txt', true], 'data', 'data', 'yes'])
        assert.deepEqual(downloads.map(request => [request.chatId, request.messageId, request.media.id, request.mode]),
            [[group, 'quoted', 'blob', 'buffer'], [group, 'quoted', 'blob', 'stream']])
    } finally { await f.app.stop() }
    await f.app.run()
    try { await assert.rejects(saved.download(), /Transport changed/) }
    finally { await f.app.stop() }
})

test('media, interactive and mutation responses reach optional capabilities with neutral data', async () => {
    const media = [], widgets = [], mutations = [], forwards = []
    const f = fixture({
        async sendMedia(request) { media.push(request); return { id: 'photo', mediaId: 'asset' } },
        async sendInteractive(request) { widgets.push(request); return { id: 'widget' } },
        async mutateMessage(request) { mutations.push(request); return { id: 'mutation' } },
        async forwardMessage(request) { forwards.push(request); return { id: 'copy' } },
    })
    const errors = [], output = []
    f.app.prism().register(new Command().name('ops').requires('basic').onError((_, error) => { errors.push(error) })
        .action(async ctx => {
            const photo = await ctx.reply({ image: Buffer.from('image'), caption: 'Hi @100', mimetype: 'image/png' })
            output.push(photo.key.id, photo.media.id, photo.mimetype)
            const widget = await ctx.send({ interactive: { kind: 'list', text: 'Choose', choices: [{ id: 'a', title: 'First' }] } })
            output.push(widget.key.id)
            await ctx.react('👍')
            await ctx.unreact()
            await ctx.pin(86400)
            await ctx.unpin()
            await ctx.delete()
            await photo.edit('new')
            output.push((await ctx.resend({}, { to: bob.id })).key.id)
            await assert.rejects(ctx.edit('foreign'), /Cannot edit/)
            await assert.rejects(ctx.reply({ text: 'cross' }, { to: bob.id }), TransportUnsupportedError)
            await assert.rejects(ctx.send({ image: Buffer.from('x'), text: 'ambiguous' }), TransportUnsupportedError)
            await assert.rejects(ctx.send({ interactive: { kind: 'list', text: 'Bad', choices: [{ id: 'a', title: 'One' }, { id: 'a', title: 'Two' }] } }), /Invalid transport interactive choice/)
        }))
    await f.app.run()
    try {
        const incoming = msg('!ops', alice, group)
        await f.ingress.receive(incoming)
        assert.deepEqual(errors, [])
        assert.deepEqual(output, ['photo', 'asset', 'image/png', 'widget', 'copy'])
        assert.equal(f.fetches, 1) // The error hook requires hydrated group context.
        assert.deepEqual(f.app.transportInfo.capabilities, ['text', 'groupMetadata', 'groupParticipants', 'mediaSend', 'interactiveSend', 'messageMutation', 'forward'])
        assert.deepEqual(media.map(x => [x.chatId, x.quoteId, x.mentions, x.kind, x.source.toString()]), [[group, incoming.id, [alice.phone], 'image', 'image']])
        assert.deepEqual(widgets, [{ chatId: group, kind: 'list', text: 'Choose', choices: [{ id: 'a', title: 'First' }] }])
        assert.deepEqual(mutations.map(x => [x.kind, x.participantId, x.messageId, x.text ?? x.duration]), [
            ['reaction', alice.id, incoming.id, '👍'], ['reaction', alice.id, incoming.id, ''],
            ['pin', alice.id, incoming.id, 86400], ['unpin', alice.id, incoming.id, undefined],
            ['delete', alice.id, incoming.id, undefined], ['edit', bot.id, 'photo', 'new'],
        ])
        assert.deepEqual(forwards, [{ chatId: bob.id, source: { chatId: group, messageId: incoming.id, fromMe: false, participantId: alice.id } }])
    } finally { await f.app.stop() }
})

test('unsupported and malformed capabilities fail before dispatch or mutation', async () => {
    assert.throws(() => fixture({ sendMedia: true }), /Invalid transport capability/)
    const f = fixture()
    let executions = 0
    f.app.prism().register(new Command().name('ping').requires('basic').action(async ctx => {
        executions++
        await assert.rejects(ctx.download(), TransportUnsupportedError)
        await assert.rejects(ctx.react('👍'), TransportUnsupportedError)
        await assert.rejects(ctx.resend(), TransportUnsupportedError)
        await assert.rejects(ctx.send({ interactive: { kind: 'button', text: 'Pick', choices: [{ id: 'a', title: 'A' }] } }), TransportUnsupportedError)
    }))
    await f.app.run()
    try {
        const ping = msg('!ping')
        await assert.rejects(f.ingress.receive({ ...ping, media: { id: '', kind: 'image' } }), /Invalid transport message ID/)
        await assert.rejects(f.ingress.receiveBatch([ping, { ...ping, mentions: ['invalid'] }]), /Invalid transport mentions/)
        await assert.rejects(f.ingress.receive({ ...ping, quoted: { ...msg('', bob), sender: bob } }), /Private chat and sender identity disagree/)
        assert.equal(executions, 0)
        await f.ingress.receive(ping)
        assert.equal(executions, 1)
        assert.deepEqual(f.sent, [])
    } finally { await f.app.stop() }
})


test('ingress sheds overload before metadata fetch or message listeners and reuses settled leases', async () => {
    let release, fetches = 0, seen = 0
    const held = new Promise(resolve => { release = resolve })
    const f = fixture({ async groupMetadata(id) { fetches++; await held; return { ...f.metadata(), id } } })
    const traces = []
    f.app.ingress({ limit: 2 }).trace(t => t.on('message', span => traces.push(span)))
        .onMessage(() => { seen++ }).register(new Command().name('ping').action('pong'))
    await f.app.run()
    try {
        const admitted = ['123@g.us', '124@g.us'].map(id => f.ingress.receive(msg('!ping', alice, id)))
        await tick()
        assert.equal(fetches, 2)
        await Promise.all(Array.from({ length: 32 }, (_, i) => f.ingress.receive(msg('!ping', alice, `9${i}@g.us`))))
        assert.equal(fetches, 2)
        assert.equal(seen, 0)
        assert.deepEqual(f.app.getIngressStats(), { active: 2, admitted: 2, dropped: 32, oversizedBatches: 0, accepting: true })
        assert.equal(traces.filter(span => span.detail === 'ingress-dropped' && span.status === 'skipped').length, 32)
        assert.throws(() => f.app.ingress({ limit: 9 }), /busy/)
        release()
        await Promise.all(admitted)
        await f.ingress.receive(msg('!ping', alice, '125@g.us'))
        assert.equal(fetches, 3)
        assert.equal(seen, 3)
        assert.equal(f.app.getIngressStats().active, 0)
        assert.deepEqual(f.sent.map(item => item.text), ['pong', 'pong', 'pong'])
    } finally { release(); await f.app.stop() }
})

test('collector replies bypass full ingress, across individual and batched deliveries', async () => {
    const f = fixture()
    const seen = []
    f.app.ingress({ limit: 1, maxBatchSize: 3 }).prism().scheduler({ limit: 1 })
        .register(new Command().name('ask').requires('basic').action(async ({ conversation }) => {
            seen.push(await conversation.waitFor({ timeout: 1000, filter: text => text === 'yes' }))
        }))
        .register(new Command().name('next').action(() => { seen.push('next') }))
    await f.app.run()
    try {
        const held = f.ingress.receive(msg('!ask'))
        await tick()
        assert.equal(f.app.getIngressStats().active, 1)
        await f.ingress.receive(msg('!next', bob))
        await f.ingress.receive(msg('yes'))
        await held
        await f.ingress.receiveBatch([msg('!ask'), msg('!next', bob), msg('yes')])
        assert.deepEqual(seen, ['yes', 'yes', 'next'])
        assert.deepEqual(f.app.getIngressStats(), { active: 0, admitted: 3, dropped: 1, oversizedBatches: 0, accepting: true })
        assert.deepEqual(await f.app.getManifest().then(m => m.ingress), { limit: 1, maxBatchSize: 3 })
        const bad = { get id() { assert.fail('oversized batch should not normalize messages') } }
        await assert.rejects(f.ingress.receiveBatch([bad, bad, bad, bad]), IngressBatchLimitError)
        assert.equal(f.app.getIngressStats().oversizedBatches, 1)
    } finally { await f.app.stop() }
})

test('standalone ingress drains unscheduled work and reopens only after stopping', async () => {
    const f = fixture()
    let release
    const held = new Promise(resolve => { release = resolve })
    assert.throws(() => f.app.ingress({ limit: 0 }), RangeError)
    f.app.ingress({ limit: 1 }).register(new Command().name('hold').action(async () => {
        await assert.rejects(f.app.stop(), /own ingress dispatch/)
        await held
        return 'done'
    }))
    await f.app.run()
    const active = f.ingress.receive(msg('!hold'))
    await tick()
    const stopping = f.app.stop()
    try {
        await tick()
        assert.equal(f.app.getIngressStats().accepting, false)
        assert.equal(f.stops, 0)
        await f.ingress.receive(msg('!hold', bob))
        assert.equal(f.app.getIngressStats().dropped, 1)
    } finally {
        release()
        await Promise.all([active, stopping])
    }
    assert.equal(f.stops, 1)
    assert.equal(f.app.getIngressStats().active, 0)
    await f.app.run()
    try {
        assert.equal(f.app.getIngressStats().accepting, true)
        await f.ingress.receive(msg('!hold'))
        assert.deepEqual(f.sent.map(record => record.text), ['done', 'done'])
    } finally { await f.app.stop() }
})


test('core discovers identity only after start, and invalid identity rolls startup back', async () => {
    let resolved, reads = 0, stops = 0, ingress
    const adapter = {
        name: 'discovery',
        get identity() { reads++; if (!resolved) throw new Error('Not authenticated'); return resolved },
        async start(value) { ingress = value; resolved = { id: '9@lid', phone: '900@s.whatsapp.net' } },
        async stop() { stops++; resolved = undefined },
        async sendText() { return { id: 'out' } },
    }
    const app = new Yabai({ transport: adapter })
    await app.getManifest()
    assert.equal(reads, 0)
    await app.run()
    assert.equal(reads, 1)
    assert.deepEqual(app.connection.connection.user, { id: '900@s.whatsapp.net', lid: '9@lid' })
    await assert.rejects(ingress.receive(msg('bad', bot, group)), /Invalid incoming sender identity/)
    await app.stop()
    adapter.start = async () => { resolved = { id: 'invalid' } }
    await assert.rejects(app.run(), /Invalid transport identity/)
    assert.equal(app.connection.connection, null)
    assert.equal(stops, 2)
})

test('SDK state tracks reconnect, rejects stale operations, and expires stopped ingress', async () => {
    let complete
    const f = fixture({ async sendText() { return new Promise(resolve => { complete = resolve }) } })
    const states = []
    f.app.on('transport.state', status => { states.push(status.state); assert.ok(Object.isFrozen(status)) })
    assert.equal(f.app.transportStatus.state, 'idle')
    assert.equal(f.app.supports('text'), true)
    assert.equal(f.app.supports('mediaSend'), false)
    assert.equal(f.app.requireCapabilities(['text']), f.app)
    assert.throws(() => f.app.requireCapabilities(['mediaSend']), TransportUnsupportedError)
    await f.app.run()
    const ingress = f.ingress, connection = f.app.connection.connection
    const old = connection.sendMessage(alice.id, { text: 'old' })
    const rejected = assert.rejects(old, { code: 'NOT_READY' })
    ingress.connectionState({ state: 'reconnecting' })
    assert.equal(f.app.transportStatus.state, 'reconnecting')
    await assert.rejects(connection.sendMessage(alice.id, { text: 'offline' }), { code: 'NOT_READY' })
    ingress.connectionState({ state: 'ready' })
    complete({ id: 'old' }); await rejected
    ingress.connectionState({ state: 'failed', code: 'CONNECTION_LOST' })
    ingress.connectionState({ state: 'ready' })
    assert.deepEqual(f.app.transportStatus, { state: 'failed', code: 'CONNECTION_LOST' })
    await f.app.stop()
    ingress.connectionState({ state: 'reconnecting' })
    assert.deepEqual(states, ['connecting', 'ready', 'reconnecting', 'ready', 'failed', 'stopping', 'stopped'])
    assert.equal(f.app.transportStatus.state, 'stopped')
})
