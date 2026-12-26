import { fixtureTransport } from '../tests/helpers/transport.mjs'
import assert from 'node:assert/strict'
import { performance } from 'node:perf_hooks'
import { Command, Yabai } from '../dist/index.js'
const logger = { info() {}, warn() {}, error() {}, trace() {}, debug() {}, child() { return this } }
const conn = { logger, user: { id: '999@s.whatsapp.net' } }
function fixture(enabled, hold) {
    let calls = 0, active = 0, peak = 0
    const app = new Yabai({ transport: fixtureTransport({ async connect() {}, async disconnect() {} }) }).useLogger(logger).usePrefix('!').compile()
    if (enabled) app.scheduler({ limit: 8, maxQueue: 128 })
    app.register(new Command().name('run').action(async () => {
        active++; peak = Math.max(peak, active); calls++
        await (hold ?? Promise.resolve()); active--
    }))
    let id = 0
    return { app, dispatch: () => app.handle({ key: { remoteJid: '123@s.whatsapp.net', id: String(++id) }, message: { conversation: '!run' } }, conn), get calls() { return calls }, get peak() { return peak } }
}
const median = values => [...values].sort((a,b)=>a-b)[Math.floor(values.length/2)]
const configs = [fixture(false), fixture(true)]
const times = [[],[]], iterations = 5000
for (const f of configs) for (let i=0;i<1000;i++) await f.dispatch()
for(let round=0;round<5;round++) for (const idx of round%2?[1,0]:[0,1]) {
    const start=performance.now(); for(let i=0;i<iterations;i++) await configs[idx].dispatch(); times[idx].push((performance.now()-start)*1000/iterations)
}
console.log(`Node ${process.version}; synthetic matched messages, no network; alternating order, median of five rounds of ${iterations}`)
console.log(JSON.stringify({ plainUs: median(times[0]), scheduledUs: median(times[1]) }))
const burst=fixture(true); await Promise.all(Array.from({length:512},()=>burst.dispatch()))
console.log(JSON.stringify({ burst:512, peak:burst.peak, calls:burst.calls, stats:burst.app.getSchedulerStats() }))

let release
const held = new Promise(resolve => { release = resolve })
const blocked = fixture(true, held)
blocked.app.scheduler({ limit: 1, maxQueue: 128, queueTimeout: 50 })
const deadlineStart = performance.now()
const activeExecution = blocked.dispatch()
try {
    await Promise.all(Array.from({ length: 512 }, () => blocked.dispatch()))
    const stats = blocked.app.getSchedulerStats()
    assert.equal(stats.active, 1)
    assert.equal(stats.queued, 0)
    assert.equal(stats.queueTimedOut, 128)
    assert.equal(stats.rejected, 384)
    console.log(JSON.stringify({ queueDeadlineMs: 50, burst: 512, settlementMs: performance.now() - deadlineStart, stats }))
} finally {
    release()
    await activeExecution
}
