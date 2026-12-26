import { fixtureTransport } from './helpers/transport.mjs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Command, Yabai, YabaiPlugin, t, stop, skip } from '../dist/index.js'

const jid = '12345@g.us', user = '123@lid', bot = '456@lid'
const raw = (text, group = false) => ({ key: { remoteJid: group ? jid : '123@s.whatsapp.net', id: 'private-message-id', ...(group ? { participant: user } : {}) }, message: { conversation: text }, pushName: 'private-name' })
const deferred = () => { let resolve; const promise = new Promise(ok => { resolve = ok }); return { promise, resolve } }
const turn = () => new Promise(resolve => setImmediate(resolve))
function fixture(mode = 'dynamic', observe = true) {
    const events = [], replies = [], errors = []
    let fetches = 0, failMetadata = false, failSend = false
    const logger = { info() {}, warn() {}, error(...args) { errors.push(args) }, trace() {}, debug() {}, child() { return this } }
    const app = new Yabai({ transport: fixtureTransport({ async connect() {}, async disconnect() {} }) })
        .useLogger(logger).usePrefix('!').useExecutionMode(mode).prism()
    if (observe) app.trace(s => s.onSpan(event => { events.push(event) }))
    const conn = { logger, user: { id: '456@s.whatsapp.net', lid: bot }, async groupMetadata(id) {
        fetches++
        if (failMetadata) throw Error('private-metadata-error')
        return { id, subject: 'private-subject', participants: [{ id: user, lid: user, phoneNumber: '123@s.whatsapp.net', admin: 'admin' }, { id: bot, lid: bot, phoneNumber: '456@s.whatsapp.net', admin: 'admin' }] }
    }, async sendMessage(id, content) {
        if (failSend) throw Error('private-send-error')
        replies.push(content.text)
        return { key: { remoteJid: id, id: 'private-reply-id', fromMe: true, ...(id === jid ? { participant: bot } : {}) }, message: { conversation: content.text } }
    } }
    return { app, conn, events, replies, errors, get fetches() { return fetches }, failMetadata() { failMetadata = true }, failSend() { failSend = true }, dispatch(text, group) { return app.handle(raw(text, group), conn) } }
}
function checkTree(events) {
    const traces = new Map()
    for (const e of events) {
        assert.ok(Object.isFrozen(e)); assert.ok(e.duration >= 0 && Number.isFinite(e.duration)); assert.ok(e.timestamp > 0)
        assert.match(e.traceId, /^[0-9a-f]{32}$/); assert.match(e.spanId, /^[0-9a-f]{16}$/)
        if (!traces.has(e.traceId)) traces.set(e.traceId, [])
        traces.get(e.traceId).push(e)
    }
    for (const spans of traces.values()) {
        const ids = new Set(spans.map(e => e.spanId))
        assert.equal(ids.size, spans.length)
        assert.equal(spans.filter(e => !e.parentSpanId).length, 1)
        for (const e of spans) if (e.parentSpanId) { assert.ok(ids.has(e.parentSpanId)); assert.notEqual(e.parentSpanId, e.spanId) }
        assert.equal(spans.at(-1).parentSpanId, undefined)
    }
    return traces
}

test('trace stage parity, nesting, frozen metadata and privacy in both engines', async () => {
    const snapshots = []
    for (const mode of ['dynamic', 'compiled']) {
        const f = fixture(mode)
        const slow = [], actions = [], validation = [], contexts = []
        f.app.trace(s => s.onSpan(e => { f.events.push(e) }).onAction(e => { actions.push(e) }).onValidation(e => { validation.push(e) }).onContext(e => { contexts.push(e) }).onSlowCommand(0, e => { slow.push(e) }))
        f.app.register(new Command().name('run').guard(() => true).derive(() => ({ value: 1 }))
            .arguments({ arg: t.string().required() }).resolve(({ value }) => ({ allowed: value > 0 }))
            .authorize(({ allowed }) => allowed).cooldown({ duration: 1000, scope: 'sender' }).onBeforeAction(() => {})
            .action(async ctx => { await ctx.reply('private-explicit-reply'); return ctx.args.arg })
            .onAfterAction(() => {}).onFinally(() => {}))
        await f.dispatch('!run private-input')
        assert.deepEqual(f.replies, ['private-explicit-reply', 'private-input'])
        assert.equal(checkTree(f.events).size, 1)
        const command = f.events.find(e => e.stage === 'command')
        assert.equal(command.name, 'run'); assert.equal(command.detail, mode); assert.equal(command.status, 'ok')
        const children = f.events.filter(e => e.parentSpanId === command.spanId)
        snapshots.push(children.filter(e => e.stage !== 'compiler').map(e => e.stage))
        assert.deepEqual(snapshots.at(-1), ['guard', 'derive', 'validation', 'resolve', 'authorize', 'rateLimit', 'beforeAction', 'action', 'afterAction', 'finalize'])
        assert.equal(actions.length, 1); assert.equal(validation.length, 1); assert.equal(slow.length, 1); assert.ok(contexts.length >= 1)
        assert.equal(f.events.filter(e => e.stage === 'send').length, 2)
        const json = JSON.stringify(f.events)
        for (const secret of ['private-', '123@s.whatsapp.net', 'private-input', 'private-explicit-reply']) assert.ok(!json.includes(secret), secret)
        assert.equal(f.app.getTraceStats().commands, 1)
    }
    assert.deepEqual(snapshots[0], snapshots[1])
})

test('guard denial and explicit stop are traced without running later stages', async () => {
    for (const mode of ['dynamic', 'compiled']) {
        const f = fixture(mode)
        f.app.register(new Command().name('deny').guard(() => false).action(() => { assert.fail('denied action') }).onFinally(() => {}))
        f.app.register(new Command().name('stop').guard(() => stop('denied')).action(() => { assert.fail('stopped action') }))
        await f.dispatch('!deny'); await f.dispatch('!stop')
        assert.deepEqual(f.events.filter(e => e.stage === 'command').map(e => e.status), ['skipped', 'stopped'])
        assert.deepEqual(f.events.filter(e => e.stage === 'guard').map(e => e.status), ['skipped', 'stopped'])
        assert.equal(f.events.some(e => e.stage === 'action'), false)
        assert.equal(f.events.filter(e => e.stage === 'finalize').length, 1)
        assert.deepEqual(f.replies, ['denied']); checkTree(f.events)
    }
})

test('validation, handled action failures and finalizer failures retain error status without exporting errors', async () => {
    for (const mode of ['dynamic', 'compiled']) {
        const f = fixture(mode)
        f.app.register(new Command().name('validate').arguments({ n: t.int().required() }).action(() => 'never').onError(() => 'handled'))
        f.app.register(new Command().name('throw').action(() => { throw Error('private-action-error') }).onError(() => 'handled'))
        f.app.register(new Command().name('cleanup').action('ok').onFinally(() => { throw Error('private-cleanup-error') }))
        for (const input of ['!validate invalid', '!throw', '!cleanup']) await f.dispatch(input)
        assert.deepEqual(f.events.filter(e => e.stage === 'command').map(e => e.status), ['error','error','error'])
        for (const stage of ['validation','action','finalize']) assert.ok(f.events.some(e => e.stage === stage && e.status === 'error'), stage)
        assert.equal(f.events.filter(e => e.stage === 'error').length, 2)
        assert.equal(f.app.getTraceStats().commandErrors, 3)
        assert.ok(!JSON.stringify(f.events).includes('private-')); checkTree(f.events)
    }
})

test('failed transport send is traced separately from response processing', async () => {
    const f = fixture('compiled'); f.failSend()
    f.app.register(new Command().name('ping').action('pong'))
    await f.dispatch('!ping')
    for (const stage of ['send','response','action','command']) assert.ok(f.events.some(e => e.stage === stage && e.status === 'error'), stage)
    assert.ok(!JSON.stringify(f.events).includes('private-send-error'))
})

test('concurrent incoming messages have distinct trace IDs and redirects remain nested under source action', async () => {
    const f = fixture('compiled')
    const target = new Command().name('target').action('target')
    const gate = deferred(); let entered = 0
    f.app.register(new Command().name('source').action(async ({ redirect }) => {
        if (++entered === 2) gate.resolve()
        await gate.promise; await redirect(target)
    }))
    await Promise.all([f.dispatch('!source'), f.dispatch('!source')])
    const traces = checkTree(f.events); assert.equal(traces.size, 2)
    for (const spans of traces.values()) {
        const source = spans.find(e => e.stage === 'command' && e.name === 'source')
        const action = spans.find(e => e.stage === 'action' && e.parentSpanId === source.spanId)
        const redirected = spans.find(e => e.stage === 'command' && e.name === 'target')
        assert.equal(redirected.parentSpanId, action.spanId)
    }
    assert.deepEqual(f.replies, ['target','target'])
})

test('Prism and compiler diagnostics distinguish basic/unmatched, fetch, shared, hit and invalidation', async () => {
    const f = fixture('compiled')
    const cmd = new Command().name('members').requires('groupMetadata').action(() => 'members')
    f.app.register(cmd).register(new Command().name('ping').action('pong'))
    await f.dispatch('ordinary message', true); await f.dispatch('!ping', true)
    assert.equal(f.fetches, 0); assert.equal(f.events.filter(e => e.stage === 'metadata').length, 0)
    assert.ok(f.events.some(e => e.stage === 'message' && e.detail === 'unmatched'))
    assert.ok(f.events.some(e => e.stage === 'context' && e.detail === 'basic'))
    await Promise.all([f.dispatch('!members', true), f.dispatch('!members', true)])
    assert.equal(f.fetches, 1)
    cmd.guard(() => true)
    await f.dispatch('!members', true)
    for (const detail of ['fetch','shared','hit']) assert.ok(f.events.some(e => e.stage === 'metadata' && e.detail === detail), detail)
    const stats = f.app.getTraceStats()
    assert.equal(stats.metadataFetches, 1); assert.equal(stats.metadataShared, 1); assert.equal(stats.metadataHits, 1)
    assert.ok(stats.compilerHits >= 1 && stats.compilerMisses >= 1)
    checkTree(f.events)
})

test('failed metadata requests and cooldown are observable without exporting group identifiers', async () => {
    const f = fixture(); f.failMetadata()
    f.app.register(new Command().name('members').requires('groupMetadata').action('members'))
    await f.dispatch('!members', true); await f.dispatch('!members', true)
    assert.equal(f.fetches, 1)
    assert.deepEqual(f.events.filter(e => e.stage === 'metadata').map(e => [e.detail,e.status]), [['fetch','error'],['cooldown','error']])
    assert.equal(f.app.getTraceStats().metadataFailures, 2)
    assert.ok(!JSON.stringify(f.events).includes(jid)); checkTree(f.events)
})

test('plugin lifecycle traces preserve dependency order and report startup rollback', async () => {
    const f = fixture(); const log = []
    const db = new YabaiPlugin({ name: 'db' }).onStart(() => { log.push('db:start') }).onStop(() => { log.push('db:stop') })
    const bad = new YabaiPlugin({ name: 'bad' }).use(db).onStart(() => { throw Error('private-start-failure') }).onStop(() => { log.push('bad:stop') })
    f.app.use(bad)
    await assert.rejects(f.app.run())
    assert.deepEqual(log, ['db:start','bad:stop','db:stop'])
    assert.deepEqual(f.events.filter(e => e.stage === 'pluginStart').map(e => [e.name,e.status]), [['db','ok'],['bad','error']])
    assert.deepEqual(f.events.filter(e => e.stage === 'pluginStop').map(e => e.name), ['bad','db'])
    assert.equal(f.events.at(-1).stage, 'startApplication'); assert.equal(f.events.at(-1).status, 'error')
    assert.ok(!JSON.stringify(f.events).includes('private-start-failure')); checkTree(f.events)
})

test('managed lifecycle roots trace preparation, startup, shutdown and nonadmitted dispatch', async () => {
    const f = fixture(); f.app.use(new YabaiPlugin({name:'plugin'}).onStart(() => {}).onStop(() => {})).command('ping', seed => seed.action('pong'))
    await f.dispatch('!ping'); assert.equal(f.events.at(-1).status, 'skipped')
    await f.app.prepare(); await f.app.run(); await f.dispatch('!ping'); await f.app.stop()
    assert.deepEqual(f.events.filter(e => !e.parentSpanId).map(e => e.stage), ['message','prepareApplication','startApplication','message','stopApplication'])
    for (const stage of ['pluginResolve','pluginStart','pluginStop','transportConnect','transportDisconnect']) assert.ok(f.events.some(e => e.stage === stage), stage)
    assert.deepEqual(f.replies,['pong']); checkTree(f.events)
})

test('observer failures do not change results and pending async observers are bounded without blocking', async () => {
    const f = fixture('dynamic', false), hold = deferred()
    f.app.trace(s => s.onAction(() => { throw Error('observer') }).onAction(async () => { throw Error('async observer') }).onSpan(() => hold.promise), { maxPendingObservers: 2 })
    f.app.register(new Command().name('ping').action('pong'))
    await f.dispatch('!ping'); await turn()
    const saturated = f.app.getTraceStats(); assert.equal(saturated.pendingObservers, 2); assert.ok(saturated.droppedObservers > 0)
    hold.resolve(); await turn(); assert.equal(f.app.getTraceStats().pendingObservers, 0)
    f.app.trace(s => s.onAction(() => { throw Error('observer') }).onAction(async () => { throw Error('async observer') }))
    await f.dispatch('!ping'); await turn()
    assert.equal(f.app.getTraceStats().observerErrors, 2); assert.deepEqual(f.replies, ['pong','pong']); assert.equal(f.errors.length, 0)
})

test('sampling, span budgets, configuration validation and disable are explicit', async () => {
    const f = fixture(); f.app.register(new Command().name('ping').action('pong'))
    f.app.trace(s => s.onSpan(e => { f.events.push(e) }), { sampleRate: 0 })
    await f.dispatch('!ping'); assert.equal(f.events.length,0); assert.equal(f.app.getTraceStats().roots,1); assert.equal(f.app.getTraceStats().sampled,0)
    f.app.trace(s => s.onSpan(e => { f.events.push(e) }), { maxSpans: 2 })
    await f.dispatch('!ping'); assert.equal(f.events.length,2); assert.ok(f.app.getTraceStats().droppedSpans > 0); checkTree(f.events)
    assert.throws(() => f.app.trace(() => {}, { sampleRate: 2 }), RangeError)
    assert.throws(() => f.app.trace(() => {}, { maxSpans: 0 }), RangeError)
    assert.throws(() => f.app.trace(async () => {}), TypeError)
    assert.throws(() => f.app.trace(s => s.on('unknown', () => {})), TypeError)
    assert.throws(() => f.app.trace(s => s.onSlowCommand(-1, () => {})), TypeError)
    f.app.disableTrace(); await f.dispatch('!ping'); assert.equal(f.events.length,2); assert.equal(f.app.getTraceStats(),undefined)
    assert.deepEqual(f.replies,['pong','pong','pong'])
})

test('observer reentry and disabled nested applications do not inherit or recursively create traces', async () => {
    const a = fixture(), b = fixture('compiled', false)
    b.app.register(new Command().name('inner').action('inner'))
    a.app.register(new Command().name('outer').action(async () => { await b.dispatch('!inner'); return 'outer' }))
    a.app.register(new Command().name('observer').action('observer'))
    a.app.trace(s => s.onSpan(e => { a.events.push(e) }).on('message', async () => { await a.dispatch('!observer') }))
    await a.dispatch('!outer'); await turn()
    assert.deepEqual(a.replies, ['outer','observer']); assert.deepEqual(b.replies,['inner'])
    assert.deepEqual(a.events.filter(e => e.stage === 'command').map(e => e.name), ['outer'])
    assert.equal(checkTree(a.events).size,1)
})

test('in-flight trace retains its observer snapshot after replacement', async () => {
    const f = fixture(), gate = deferred(), entered = deferred(), next = []
    f.app.register(new Command().name('slow').action(async () => { entered.resolve(); await gate.promise; return 'done' }))
    const pending = f.dispatch('!slow'); await entered.promise
    f.app.trace(s => s.onSpan(e => { next.push(e) }))
    gate.resolve(); await pending; await f.dispatch('!slow')
    assert.equal(checkTree(f.events).size,1); assert.equal(checkTree(next).size,1)
    assert.notEqual(f.events.at(-1).traceId,next.at(-1).traceId)
})

test('detached work cannot emit orphan spans after the dispatch root has completed', async () => {
    const f = fixture('compiled'), gate = deferred()
    let detached
    const send = f.conn.sendMessage
    f.conn.sendMessage = async (...args) => { await gate.promise; return send.apply(f.conn,args) }
    f.app.register(new Command().name('detach').action(ctx => { detached = ctx.send('late') }))
    await f.dispatch('!detach')
    const count = f.events.length
    assert.equal(f.events.at(-1).stage, 'message')
    gate.resolve(); await detached
    assert.equal(f.events.length, count)
    assert.ok(f.app.getTraceStats().droppedSpans >= 1)
    assert.deepEqual(f.replies, ['late'])
    checkTree(f.events)
})
