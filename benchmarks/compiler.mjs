import { performance } from 'node:perf_hooks'
import { Command, t } from '../dist/index.js'
const conn = { logger: { warn() {}, error({ err }) { throw err } } }
const bots = { dynamic: { executionMode: 'dynamic' }, compiled: { executionMode: 'compiled' } }
const msg = text => ({ text, kind: 'private', sender: { id: 'sender' }, chat: { id: 'chat' }, mentions: [], key: { id: 'benchmark' }, clone(overrides = {}) { return { ...this, ...overrides } } })
const plain = new Command().name('run').action(() => {})
const guarded = new Command().name('run').guard(() => true).action(() => {})
const validated = new Command().name('run').guard(() => true)
    .arguments({ query: t.string().required() })
    .options({ count: t.int().alias('n').default(1), verbose: t.boolean().alias('v').default(false), tags: t.array(t.string().required()).default([]) })
    .resolve(ctx => ({ allowed: ctx.options.count > 0 })).authorize(ctx => ctx.allowed)
    .rateLimit({ duration: 60_000, limit: Number.MAX_SAFE_INTEGER, scope: 'sender' })
    .onFinally(() => {}).action(() => {})
const cases = [['plain', plain, '!run'], ['guard', guarded, '!run'], ['structured', validated, '!run "hello world" -n 20 -v --tags a b']]
async function sample(command, input, mode, count) {
    const start = performance.now()
    for (let i = 0; i < count; i++) await command.handle(bots[mode], msg(input), conn, '!')
    return (performance.now() - start) / count * 1000
}
console.log(`Node ${process.version}; microseconds per synthetic matched message; no network or response delivery`)
for (const [name, command, input] of cases) {
    await sample(command, input, 'dynamic', 3000); await sample(command, input, 'compiled', 3000)
    const results = { dynamic: [], compiled: [] }
    const revision = command.getExecutionPlanInfo().revision
    for (let round = 0; round < 7; round++) for (const mode of (round % 2 ? ['compiled', 'dynamic'] : ['dynamic', 'compiled'])) results[mode].push(await sample(command, input, mode, 15000))
    console.log(JSON.stringify({ name, dynamicUs: +results.dynamic.sort((a,b) => a-b)[3].toFixed(3), compiledUs: +results.compiled.sort((a,b) => a-b)[3].toFixed(3), recompilations: command.getExecutionPlanInfo().revision - revision }))
}
