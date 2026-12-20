import { performance } from 'node:perf_hooks'
import { Command, t } from '../dist/index.js'

const bot = {}, conn = { logger: { warn() {}, error({ err }) { throw err } } }
const message = text => ({
    text, kind: 'private', sender: { id: 'test' }, chat: { id: 'chat' }, mentions: [],
    key: { id: 'benchmark' }, clone(overrides = {}) { return { ...this, ...overrides } },
})
function workload(depth, visibility) {
    const root = new Command().name('root').as(visibility)
    if (visibility === 'global') root.decorate('base', 1).state('count', 0)
        .options({ increment: t.int().default(1) }).derive(() => ({ value: 1 }))
        .authorize(ctx => ctx.value + ctx.base > 0)
    function descend(parent, remaining) {
        if (!remaining) return visibility === 'global'
            ? parent.action(ctx => { ctx.store.count += ctx.options.increment })
            : parent.action(() => {})
        return parent.mount(child => descend(child.name('child'), remaining - 1))
    }
    return { command: descend(root, depth), text: '!root' + ' child'.repeat(depth), depth, visibility }
}
const workloads = [1, 4, 8].flatMap(depth => ['local', 'global'].map(v => workload(depth, v)))
async function sample({command, text}, n) {
    const start = performance.now()
    for (let i = 0; i < n; i++) await command.handle(bot, message(text), conn, '!')
    return (performance.now() - start) / n
}
for (const workload of workloads) await sample(workload, 2000)
const results = workloads.map(() => [])
for (let round = 0; round < 5; round++) for (let offset = 0; offset < workloads.length; offset++) {
    const i = (round + offset) % workloads.length
    results[i].push(await sample(workloads[i], 10000))
}
console.log(`Node ${process.version}; nested synthetic matches, 10,000 executions per round; global includes schema, derive, authorization and shared-state update; no network`)
for (let i = 0; i < workloads.length; i++) {
    const { depth, visibility } = workloads[i]
    console.log(JSON.stringify({ depth, visibility, medianMs: +results[i].sort((a,b) => a-b)[2].toFixed(5) }))
}
