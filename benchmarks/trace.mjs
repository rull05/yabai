import { fixtureTransport } from '../tests/helpers/transport.mjs'
import assert from 'node:assert/strict'
import { performance } from 'node:perf_hooks'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import * as current from '../dist/index.js'
// Optional exact previous built release, for disabled-path comparison.
const baseline = process.env.YABAI_BASELINE ? await import(pathToFileURL(resolve(process.env.YABAI_BASELINE)).href) : undefined
const logger = { info() {}, warn() {}, error({ err }) { throw err }, trace() {}, debug() {}, child() { return this } }
const raw = text => ({ key: { remoteJid: '123@s.whatsapp.net', id: 'bench' }, message: { conversation: text } })
const conn = { logger, user: { id: '456@s.whatsapp.net' } }
function fixture(lib, mode, workload) {
    const app = new lib.Yabai({ transport: fixtureTransport() }).useLogger(logger).usePrefix('!').compile().prism()
    let actions = 0, observed = 0
    const command = new lib.Command().name('run')
    if (workload === 'structured') command.guard(() => true).arguments({ query: lib.t.string().required() })
        .options({ limit: lib.t.int().default(10) }).resolve(({ options }) => ({ allowed: options.limit > 0 }))
        .authorize(({ allowed }) => allowed).onFinally(() => {})
    command.action(() => { actions++ })
    app.register(command)
    if (mode === 'sampled' || mode === 'full') app.trace(trace => trace.onSpan(() => { observed++ }), { sampleRate: mode === 'full' ? 1 : 0.01 })
    return { app, get actions() { return actions }, get observed() { return observed } }
}
async function sample(f, message, count, expected) {
    const previous = f.actions, spans = f.observed, started = performance.now()
    for (let i = 0; i < count; i++) await f.app.handle(message, conn)
    const us = (performance.now() - started) / count * 1000
    assert.equal(f.actions - previous, expected)
    return { us, spans: f.observed - spans }
}
const count = Number(process.env.BENCH_COUNT ?? 5000), rounds = 5
console.log(`Node ${process.version}; median microseconds per synthetic private message; ${rounds} rounds of ${count}; no network; synchronous counter observer`)
for (const workload of ['plain', 'structured']) {
    const input = raw(workload === 'plain' ? '!run' : '!run "hello world" --limit 20')
    const cases = [...(baseline ? [['baseline', baseline]] : []), ['disabled', current], ['sampled', current], ['full', current]]
    const fixtures = cases.map(([mode, lib]) => ({ mode, f: fixture(lib, mode, workload), results: [] }))
    for (const { f } of fixtures) await sample(f, input, 1000, 1000)
    for (let round = 0; round < rounds; round++) {
        for (const { f, results } of round % 2 ? [...fixtures].reverse() : fixtures) results.push(await sample(f, input, count, count))
    }
    for (const { mode, f, results } of fixtures) {
        const median = results.map(r => r.us).sort((a,b) => a-b)[Math.floor(rounds/2)]
        if (mode === 'full') assert.equal(f.app.getTraceStats().sampled, rounds * count + 1000)
        console.log(JSON.stringify({ workload, mode, us: +median.toFixed(3), spans: results.reduce((n,r) => n+r.spans,0) }))
    }
}
