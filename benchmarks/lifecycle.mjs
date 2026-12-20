import { performance } from 'node:perf_hooks'
import { Command, t } from '../dist/index.js'

const conn = { logger: { warn() {}, error({ err }) { throw err } } }
const bot = {}
const message = text => ({
    text, kind: 'private', sender: { id: 'test' }, chat: { id: 'chat' }, mentions: [],
    key: { id: 'benchmark' }, clone(overrides = {}) { return { ...this, ...overrides } },
})
const plain = new Command().name('run').action(() => {})
const guarded = new Command().name('run').guard(() => true).action(() => {})
const authorized = new Command().name('run').guard(() => true)
    .options({ count: t.int().default(1) }).authorize(ctx => ctx.options.count > 0)
    .rateLimit({ duration: 60_000, limit: Number.MAX_SAFE_INTEGER, scope: 'sender' })
    .onFinally(() => {}).action(() => {})
const workloads = [['plain', plain], ['guard', guarded], ['guard + validation + authorize + quota + finalizer', authorized]]
async function sample(cmd, n) {
    const start = performance.now()
    for (let i = 0; i < n; i++) await cmd.handle(bot, message('!run'), conn, '!')
    return (performance.now() - start) / n
}
for (const [, cmd] of workloads) await sample(cmd, 2000)
const results = workloads.map(() => [])
for (let round = 0; round < 5; round++) {
    for (let offset = 0; offset < workloads.length; offset++) {
        const i = (round + offset) % workloads.length
        results[i].push(await sample(workloads[i][1], 10000))
    }
}
console.log(`Node ${process.version}; synthetic matched messages; no network, no reply delivery, 10,000 executions per round`)
for (let i = 0; i < workloads.length; i++) {
    console.log(JSON.stringify({ workload: workloads[i][0], medianMs: +results[i].sort((a, b) => a - b)[2].toFixed(5) }))
}
