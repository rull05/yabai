import { fixtureTransport } from '../tests/helpers/transport.mjs'
import { performance } from 'node:perf_hooks'
import { Command, Yabai, YabaiPlugin } from '../dist/index.js'

const logger = { info() {}, warn() {}, error() {}, trace() {}, debug() {}, child() { return this } }
const conn = { logger }
const fixture = () => new Yabai({ transport: fixtureTransport({ async connect() {}, async disconnect() {} }) }).useLogger(logger).usePrefix('!')
const median = samples => [...samples].sort((a, b) => a - b)[Math.floor(samples.length / 2)]
const fixed = n => Number(n.toFixed(4))
console.log(`Node ${process.version}; synthetic plugin graph and private-message dispatch; no network, database, or reply delivery.`)
for (const size of [100, 1000]) {
    const times = []
    let count = 0
    for (let round = 0; round < 5; round++) {
        let loads = 0, starts = 0
        const common = new YabaiPlugin({ name: 'common' }).onStart(() => { starts++ })
        const shared = async () => { loads++; return common }
        const app = fixture()
        for (let i = 0; i < size; i++) app.use(new YabaiPlugin({ name: `plugin-${i}` }).use(shared))
        const before = performance.now()
        await app.prepare()
        times.push(performance.now() - before)
        await app.run()
        if (loads !== 1 || starts !== 1) throw Error('Plugin deduplication failed')
        count = app.pluginNames.length
        await app.stop()
    }
    console.log(JSON.stringify({ graphNodes: count, sharedLoaderCalls: 1, sharedInitializations: 1, medianPrepareMs: fixed(median(times)) }))
}
const iterations = 10000
let calls = 0
const standalone = fixture().register(new Command().name('ping').action(() => { calls++ }))
const composed = fixture().use(new YabaiPlugin({ name: 'ping' }).command('ping', seed => seed.action(() => { calls++ })))
await standalone.run()
await composed.run()
const sample = async (app, count) => {
    const start = performance.now()
    for (let i = 0; i < count; i++) {
        await app.handle({ key: { remoteJid: '12345@s.whatsapp.net', id: 'benchmark' }, message: { conversation: i % 2 ? '!ping' : 'ordinary chat' } }, conn)
    }
    return (performance.now() - start) / count
}
await sample(standalone, 2000)
await sample(composed, 2000)
const a = [], b = []
for (let i = 0; i < 5; i++) {
    if (i % 2) { b.push(await sample(composed, iterations)); a.push(await sample(standalone, iterations)) }
    else { a.push(await sample(standalone, iterations)); b.push(await sample(composed, iterations)) }
}
await standalone.stop()
await composed.stop()
console.log(JSON.stringify({ iterationsPerRound: iterations, rounds: 5, actionCalls: calls, standaloneMs: fixed(median(a)), composedMs: fixed(median(b)), workload: 'half exact hits, half misses' }))
