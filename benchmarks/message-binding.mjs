import { performance } from 'node:perf_hooks'
import { Yabai, YabaiMessage } from 'yabai/core'
const logger = { child() { return this }, trace() {}, debug() {}, info() {}, warn() {}, error() {} }
const app = new Yabai({ transport: { name: 'benchmark', identity: { id: '9@lid' }, async start() {}, async stop() {}, async sendText() { return { id: 'out' } } } })
const conn = { logger, user: { id: '9@lid' } }
const raw = { key: { remoteJid: '1@lid', id: 'in' }, message: { conversation: 'hello' } }
const make = () => YabaiMessage.create(app, raw, conn)
const existing = make(), source = make()
void existing.reply; void source.reply
const jobs = {
    construct: () => make(),
    constructAndRead: () => make().reply,
    cachedRead: () => existing.reply,
    cloneAndRead: () => source.clone().reply,
}
const count = 50_000, rounds = 7, results = Object.fromEntries(Object.keys(jobs).map(key => [key, []]))
let sink
for (const job of Object.values(jobs)) for (let i = 0; i < 10_000; i++) sink = job()
for (let round = 0; round < rounds; round++) {
    const entries = Object.entries(jobs)
    if (round % 2) entries.reverse()
    for (const [name, job] of entries) {
        const start = performance.now()
        for (let i = 0; i < count; i++) sink = job()
        results[name].push((performance.now() - start) * 1e3 / count)
    }
}
console.log({ node: process.version, count, rounds, medianUs: Object.fromEntries(Object.entries(results).map(([key, samples]) => [key, samples.sort((a,b) => a-b)[Math.floor(rounds/2)]])) })
void sink
