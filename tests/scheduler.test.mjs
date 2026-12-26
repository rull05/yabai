import { fixtureTransport } from './helpers/transport.mjs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { Command, Yabai, YabaiPlugin, t } from '../dist/index.js'

const deferred = () => {
    let resolve, reject
    const promise = new Promise((ok, fail) => { resolve = ok; reject = fail })
    return { promise, resolve, reject }
}
const tick = () => new Promise(resolve => setImmediate(resolve))
const until = async predicate => {
    for (let i = 0; i < 200; i++) { if (predicate()) return; await delay(1) }
    assert.fail('Condition did not become true')
}
const policy = (overrides = {}) => ({ limit: 1, scope: 'global', strategy: 'queue', maxQueue: 10, ...overrides })
const fixture = mode => {
    const events = [], replies = [], errors = []
    const logger = { info() {}, warn() {}, error(data) { errors.push(data.err) }, trace() {}, debug() {}, child() { return this } }
    const app = new Yabai({ transport: fixtureTransport({ async connect() { events.push('connect') }, async disconnect() { events.push('disconnect') } }) }).useLogger(logger).usePrefix('!').useExecutionMode(mode)
    const conn = { logger, user: { id: '999@s.whatsapp.net' }, async sendMessage(jid, value) { replies.push(value.text); return { key: { remoteJid: jid, id: 'reply', fromMe: true }, message: { conversation: value.text } } } }
    let seq = 0
    const dispatch = (text, jid = '123@s.whatsapp.net', alt) => app.handle({ key: { remoteJid: jid, remoteJidAlt: alt, id: String(++seq) }, message: { conversation: text } }, conn)
    return { app, events, replies, errors, dispatch }
}

for (const mode of ['dynamic', 'compiled']) {
    test(`${mode}: bounded FIFO, overflow and finalization retain slots`, async () => {
        const f = fixture(mode), first = deferred(), cleanup = deferred(), events = []
        f.app.register(new Command().name('run').concurrency(policy({maxQueue: 2})).action(async ({ query }) => {
            events.push(`start:${query}`)
            if (query === 'a') await first.promise
            events.push(`end:${query}`)
            return query
        }).onFinally(async ({ query }) => { if (query === 'a') await cleanup.promise; events.push(`final:${query}`) }))
        const a = f.dispatch('!run a'); await until(() => events.length === 1)
        const b = f.dispatch('!run b'), c = f.dispatch('!run c'), d = f.dispatch('!run d')
        await d; assert.equal(f.app.getSchedulerStats().queued, 2); assert.equal(f.app.getSchedulerStats().rejected, 1)
        first.resolve(); await until(() => events.includes('end:a')); assert.equal(f.app.getSchedulerStats().active, 1)
        assert.deepEqual(events, ['start:a','end:a'])
        cleanup.resolve(); await Promise.all([a,b,c])
        assert.deepEqual(events, ['start:a','end:a','final:a','start:b','end:b','final:b','start:c','end:c','final:c'])
        assert.equal(f.app.getSchedulerStats().active, 0); assert.equal(f.app.getSchedulerStats().queued, 0)
    })
    test(`${mode}: timeout aborts cooperatively, suppresses late reply and does not release early`, async () => {
        const f = fixture(mode), finish = deferred(), entered = deferred(), aborted = deferred(), errors = [], outcomes = [], started = []
        f.app.register(new Command().name('run').concurrency(policy()).timeout(20).action(async ({ signal, query }) => {
            started.push(query)
            if (query === 'slow') { signal.addEventListener('abort', () => aborted.resolve(signal.reason), { once: true }); entered.resolve(); await finish.promise }
            return query
        }).onError((ctx, error) => { errors.push(error.code); assert.equal(ctx.signal.aborted, true); return 'not sent' })
            .onFinally((ctx, outcome) => outcomes.push([ctx.query, outcome.kind])))
        const a = f.dispatch('!run slow'); await entered.promise
        const b = f.dispatch('!run fast'); assert.equal((await aborted.promise).code, 'EXECUTION_TIMEOUT')
        assert.deepEqual(started, ['slow']); assert.equal(f.app.getSchedulerStats().active, 1)
        assert.equal(f.app.getSchedulerStats().queued, 1)
        finish.resolve(); await Promise.all([a,b])
        assert.deepEqual(started, ['slow','fast']); assert.deepEqual(errors, ['EXECUTION_TIMEOUT'])
        assert.deepEqual(outcomes, [['slow','failed'],['fast','completed']]); assert.deepEqual(f.replies, ['fast'])
        assert.equal(f.app.getSchedulerStats().timedOut, 1)
    })
    test(`${mode}: deadline in validation prevents authorization, quota and action`, async () => {
        const f = fixture(mode), seen = []
        f.app.register(new Command().name('run').timeout(10)
            .arguments({ query: t.refineAsync(t.string().required(), async () => { await delay(30); return true }, 'invalid') })
            .authorize(() => { seen.push('authorize'); return true }).action(() => seen.push('action'))
            .onError((_, error) => seen.push(error.code)).onFinally((_, outcome) => seen.push(outcome.kind)))
        await f.dispatch('!run value'); assert.deepEqual(seen, ['EXECUTION_TIMEOUT','failed'])
    })
}

test('per-chat FIFO permits independent chats, sender aliases share buckets', async () => {
    const f = fixture('compiled'), gate = deferred(), starts = []
    f.app.register(new Command().name('run').concurrency(policy({scope:'chat'})).action(async ({ query }) => { starts.push(query); if(query==='a') await gate.promise }))
    const a = f.dispatch('!run a'); await until(() => starts.length === 1)
    const b = f.dispatch('!run b'), c = f.dispatch('!run c','456@s.whatsapp.net'); await c
    assert.deepEqual(starts, ['a','c']); gate.resolve(); await Promise.all([a,b]); assert.deepEqual(starts,['a','c','b'])
    const hold = deferred(), entered = deferred(); let calls = 0
    f.app.register(new Command().name('sender').concurrency(policy({scope:'sender',strategy:'reject'})).action(async () => { calls++; entered.resolve(); await hold.promise }))
    const p = f.dispatch('!sender','111@lid','123@s.whatsapp.net'); await entered.promise
    await f.dispatch('!sender','123@s.whatsapp.net'); assert.equal(calls,1); hold.resolve(); await p
})

test('inherited and composed policies are atomic; distinct applications are isolated', async () => {
    const a = fixture('compiled'), b = fixture('compiled'), gate = deferred(), starts = []
    const shared = new Command().concurrency(policy({scope:'global',strategy:'reject'}))
    const child = new Command().name('leaf').use(shared).action(async ({ query }) => { starts.push(query); if(query==='a') await gate.promise })
    const root = new Command().name('root').concurrency(policy({scope:'chat'})).mount(child)
    const sibling = new Command().name('other').use(shared).action(({ query }) => { starts.push(query) })
    a.app.register(root).register(sibling); b.app.register(sibling)
    const p = a.dispatch('!root leaf a'); await until(() => starts.length === 1)
    await a.dispatch('!other rejected','555@s.whatsapp.net'); await b.dispatch('!other separate')
    assert.deepEqual(starts,['a','separate']); gate.resolve(); await p
    assert.equal(a.app.getSchedulerStats().active,0); await a.dispatch('!other after'); assert.deepEqual(starts,['a','separate','after'])
})

test('queued work rechecks live authorization and rejected work never charges rate quota', async () => {
    const f = fixture('compiled'), gate = deferred(), started = deferred(), calls = []
    const cmd = new Command().name('run').concurrency(policy({maxQueue:1})).rateLimit({scope:'global',limit:2,duration:60_000}).action(async ({query}) => { calls.push(query); if(query==='a'){started.resolve();await gate.promise} })
    f.app.register(cmd); const a=f.dispatch('!run a'); await started.promise
    const b=f.dispatch('!run b'); await until(()=>f.app.getSchedulerStats().queued===1)
    await f.dispatch('!run rejected'); cmd.guard(({text})=>!text.endsWith('b')); gate.resolve(); await Promise.all([a,b])
    await f.dispatch('!run after'); assert.deepEqual(calls,['a','after'])
})

test('nested redirects fail fast on contention, and available nested execution inherits cancellation', async () => {
    const f = fixture('compiled'), calls = []
    const child = new Command().name('child').action(()=>calls.push('child'))
    const source = new Command().name('source').action(async ({redirect})=>{ await redirect(child); calls.push('source') })
    f.app.scheduler({limit:1}).register(source).register(child)
    await f.dispatch('!source'); assert.deepEqual(calls,['source']); assert.equal(f.app.getSchedulerStats().rejected,1)
    f.app.scheduler({limit:2}); await f.dispatch('!source'); assert.deepEqual(calls,['source','child','source'])
    const observed = deferred()
    const target = new Command().name('target').action(async ({signal})=>{ await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true})); observed.resolve(signal.reason.code) })
    f.app.register(new Command().name('timed').timeout(20).action(async ({redirect})=>{await redirect(target)})).register(target)
    await f.dispatch('!timed'); assert.equal(await observed.promise,'EXECUTION_TIMEOUT'); assert.equal(f.app.getSchedulerStats().active,0)
})

test('application-wide capacity, macro policy and managed shutdown drain FIFO', async () => {
    const f = fixture('compiled'), hold = deferred(), started = deferred(), seen = []
    const plugin = new YabaiPlugin({name:'pool'}).extend(seed=>seed.macro({limited:()=>({concurrency:policy(),timeout:1000})}))
    f.app.scheduler({limit:1,maxQueue:2}).use(plugin).command('run',seed=>seed.configure({limited:true}).action(async({query})=>{seen.push(query);if(query==='a'){started.resolve();await hold.promise}})).onApplicationStop(()=>seen.push('cleanup'))
    await f.app.run(); const a=f.dispatch('!run a'); await started.promise
    const b=f.dispatch('!run b'); await until(()=>f.app.getSchedulerStats().queued===1)
    const stopping=f.app.stop(); await tick(); assert.equal(f.app.getSchedulerStats().accepting,false); assert.deepEqual(f.events,['connect'])
    await f.dispatch('!run ignored'); hold.resolve(); await Promise.all([a,b,stopping])
    assert.deepEqual(seen,['a','b','cleanup']); assert.deepEqual(f.events,['connect','disconnect']); await f.app.run(); await f.dispatch('!run restart'); assert.ok(seen.includes('restart')); await f.app.stop()
})

test('cancel shutdown drops waiting jobs, aborts active jobs and waits for finalizers', async () => {
    const f = fixture('compiled'), entered=deferred(), cleanup=deferred(), aborted=deferred(), seen=[]
    f.app.scheduler({limit:1,shutdown:'cancel'}).command('run',seed=>seed.action(async({signal,query})=>{seen.push(query);entered.resolve();await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));aborted.resolve(signal.reason.code);return 'late'}).onFinally(async()=>cleanup.promise))
    await f.app.run(); const a=f.dispatch('!run a'); await entered.promise; const b=f.dispatch('!run b'); await until(()=>f.app.getSchedulerStats().queued===1)
    const stopping=f.app.stop(); assert.equal(await aborted.promise,'EXECUTION_CANCELLED'); await b; assert.equal(f.app.getSchedulerStats().active,1); assert.equal(f.app.getSchedulerStats().cancelled,2)
    assert.deepEqual(f.events,['connect']); cleanup.resolve(); await Promise.all([a,stopping]); assert.deepEqual(seen,['a']); assert.deepEqual(f.replies,[]); assert.deepEqual(f.events,['connect','disconnect'])
})

test('queue traces are correlated, and scheduler lifecycle reentry fails without closing pool', async () => {
    const f=fixture('compiled'), spans=[]; f.app.scheduler({limit:1}).trace(s=>s.on('queue',event=>spans.push(event)))
    f.app.register(new Command().name('run').action(async()=>{await assert.rejects(f.app.stop(),{code:'INVALID_POLICY'});return 'ok'}))
    await f.dispatch('!run'); assert.equal(f.app.getSchedulerStats().accepting,true); assert.deepEqual(f.replies,['ok']); assert.equal(spans.length,1); assert.ok(spans[0].parentSpanId); assert.equal(spans[0].status,'ok')
})

test('invalid options and reserved signal cannot partially configure a policy or macro', () => {
    const command=new Command(); assert.throws(()=>command.concurrency(policy({limit:0})),RangeError); assert.throws(()=>command.timeout(0),RangeError); assert.throws(()=>command.decorate('signal',{}),TypeError)
    const extension=new Command().macro({broken:()=>({concurrency:policy(),timeout:0})}); assert.throws(()=>extension.configure({broken:true})); assert.deepEqual(extension.getAppliedMacroNames(),[])
    const f=fixture('dynamic'); assert.throws(()=>f.app.scheduler({maxQueue:-1}),RangeError)
})

for (const mode of ['dynamic', 'compiled']) {
    test(`${mode}: expired queue entries spare hooks and quota and make space for a new ticket`, async () => {
        const f = fixture(mode), entered = deferred(), release = deferred()
        const seen = [], spans = []
        f.app.scheduler({ limit: 1, maxQueue: 1, queueTimeout: 100 }).trace(s => s.on('queue', event => spans.push(event)))
        f.app.register(new Command().name('wait').concurrency(policy({ queueTimeout: 10 }))
            .rateLimit({ scope: 'global', limit: 2, duration: 60_000 })
            .guard(ctx => { seen.push(ctx.text); return true })
            .action(async ({ query }) => {
                if (query === 'held') { entered.resolve(); await release.promise }
                return query
            }).onError(() => { seen.push('error') }).onFinally(() => { seen.push('finalized') }))
        f.app.register(new Command().name('replace').action('replacement'))
        const active = f.dispatch('!wait held')
        await entered.promise
        try {
            await f.dispatch('!wait expires')
            assert.equal(f.app.getSchedulerStats().queued, 0)
            assert.equal(f.app.getSchedulerStats().active, 1)
            assert.deepEqual(seen, ['!wait held'])
            const replacement = f.dispatch('!replace')
            release.resolve()
            await Promise.all([active, replacement])
            await f.dispatch('!wait remaining-quota')
            assert.deepEqual(f.replies, ['held', 'replacement', 'remaining-quota'])
            assert.deepEqual(seen, ['!wait held', 'finalized', '!wait remaining-quota', 'finalized'])
            const stats = f.app.getSchedulerStats()
            assert.equal(stats.queueTimedOut, 1)
            assert.equal(stats.timedOut, 0)
            assert.equal(stats.rejected, 0)
            assert.equal(spans.filter(span => span.status === 'skipped' && span.detail === 'queue-timeout').length, 1)
        } finally { release.resolve(); await active }
    })
}

test('a monotonic queue deadline is enforced before admission even if the timer has not fired', async () => {
    const f = fixture('dynamic'), entered = deferred(), release = deferred()
    const ran = []
    f.app.scheduler({ limit: 1, queueTimeout: 30 })
        .register(new Command().name('hold').action(async () => { entered.resolve(); await release.promise }))
        .register(new Command().name('next').action(() => { ran.push('next') }))
    const active = f.dispatch('!hold')
    await entered.promise
    const queued = f.dispatch('!next')
    // Poll only through microtasks so no timer can run before the queue is populated.
    for (let attempt = 0; attempt < 100 && !f.app.getSchedulerStats().queued; attempt++) await Promise.resolve()
    assert.equal(f.app.getSchedulerStats().queued, 1)
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 45)
    release.resolve()
    await Promise.all([active, queued])
    assert.deepEqual(ran, [])
    assert.equal(f.app.getSchedulerStats().queueTimedOut, 1)
})

test('drain honours queue deadlines while cancel removes waiting tickets and their timer', async () => {
    for (const shutdown of ['drain', 'cancel']) {
        const f = fixture('compiled'), entered = deferred(), release = deferred()
        f.app.scheduler({ limit: 1, queueTimeout: shutdown === 'drain' ? 30 : 60_000, shutdown })
            .register(new Command().name('hold').action(async () => { entered.resolve(); await release.promise }))
            .register(new Command().name('next').action('should not run'))
        await f.app.run()
        f.events.length = 0
        const active = f.dispatch('!hold')
        await entered.promise
        const queued = f.dispatch('!next')
        for (let attempt = 0; attempt < 100 && !f.app.getSchedulerStats().queued; attempt++) await Promise.resolve()
        assert.equal(f.app.getSchedulerStats().queued, 1)
        const stopping = f.app.stop()
        try {
            await queued
            assert.equal(f.app.getSchedulerStats().queueTimedOut, shutdown === 'drain' ? 1 : 0)
            assert.equal(f.app.getSchedulerStats().cancelled, shutdown === 'cancel' ? 2 : 0)
            assert.equal(f.app.getSchedulerStats().active, 1)
            assert.deepEqual(f.events, [])
        } finally {
            release.resolve()
            await Promise.all([active, stopping])
        }
        assert.deepEqual(f.events, ['disconnect'])
        assert.deepEqual(f.replies, [])
    }
})

test('manifest preserves optional queue deadlines and configuration rejects invalid values atomically', async () => {
    const f = fixture('compiled')
    f.app.scheduler({ limit: 2, queueTimeout: 400 })
        .register(new Command().name('one').concurrency(policy({ queueTimeout: 250 })).action('one'))
    assert.throws(() => f.app.scheduler({ queueTimeout: 0 }), RangeError)
    assert.throws(() => new Command().concurrency(policy({ queueTimeout: Infinity })), RangeError)
    const manifest = await f.app.getManifest()
    assert.equal(manifest.scheduler.queueTimeout, 400)
    assert.equal(manifest.scheduler.limit, 2)
    assert.equal(manifest.commands[0].policies.concurrency[0].queueTimeout, 250)
})

test('a later ticket with a shorter deadline expires without disturbing earlier FIFO work', async () => {
    const f = fixture('compiled'), entered = deferred(), release = deferred()
    f.app.scheduler({ limit: 1, queueTimeout: 1000 })
        .register(new Command().name('hold').action(async () => { entered.resolve(); await release.promise }))
        .register(new Command().name('long').action(({ query }) => query))
        .register(new Command().name('short').concurrency(policy({ queueTimeout: 10 })).action('not admitted'))
    const active = f.dispatch('!hold')
    await entered.promise
    const first = f.dispatch('!long first')
    const second = f.dispatch('!long second')
    const short = f.dispatch('!short')
    try {
        await short
        assert.equal(f.app.getSchedulerStats().queueTimedOut, 1)
        assert.equal(f.app.getSchedulerStats().queued, 2)
    } finally {
        release.resolve()
        await Promise.all([active, first, second])
    }
    assert.deepEqual(f.replies, ['first', 'second'])
    assert.equal(f.app.getSchedulerStats().queueTimedOut, 1)
})
