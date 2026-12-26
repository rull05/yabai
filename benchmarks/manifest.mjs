import { fixtureTransport } from '../tests/helpers/transport.mjs'
import assert from 'node:assert/strict'
import { performance } from 'node:perf_hooks'
import { Command, Yabai, t } from '../dist/index.js'
const logger = { info() {}, warn() {}, error() {}, trace() {}, debug() {}, child() { return this } }
const median = values => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]
const schema = t.object({ name: t.string().required(), values: t.array(t.int()).required() }).required()
console.log(`Node ${process.version}; manifest snapshot + JSON serialization; five rounds; synthetic declarations, no network`)
for (const count of [100, 1000, 5000]) {
    const app = new Yabai({ transport: fixtureTransport() }).useLogger(logger).usePrefix('!')
    for (let i = 0; i < count; i++) app.register(new Command().name(`cmd${i}`).arguments({ input: schema }).action('ok'))
    const expected = JSON.stringify(await app.getManifest())
    const times = [], iterations = count === 5000 ? 5 : count === 1000 ? 15 : 50
    for (let round = 0; round < 5; round++) {
        const start = performance.now()
        for (let i = 0; i < iterations; i++) assert.equal(JSON.stringify(await app.getManifest()), expected)
        times.push((performance.now() - start) / iterations)
    }
    console.log(JSON.stringify({ commands: count, iterationsPerRound: iterations, medianMs: +median(times).toFixed(3), jsonBytes: Buffer.byteLength(expected) }))
}
