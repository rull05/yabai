import { performance } from 'node:perf_hooks'
import assert from 'node:assert/strict'
import { Command, t } from '../dist/index.js'

const bot = {}, conn = { logger: { warn() {}, error({ err }) { throw err } } }
const message = () => ({
    text: '!run', kind: 'private', sender: { id: 'test' }, chat: { id: 'chat' }, mentions: [],
    key: { id: 'benchmark' }, clone(overrides = {}) { return { ...this, ...overrides } },
})
let expansions = 0
const guard = () => true
const options = { count: t.int().default(1) }
const resolve = ctx => ({ doubled: ctx.options.count * 2 })
const authorize = ctx => ctx.doubled > 0
const action = () => {}
const extension = new Command().macro({
    base: () => { expansions++; return { guard, options, resolve, authorize } },
}).macro({
    workload: () => ({ configure: { base: true } }),
})
const factories = [
    ['direct', () => new Command().name('run').guard(guard).options(options).resolve(resolve).authorize(authorize).action(action)],
    ['macro', () => new Command().name('run').use(extension).configure({ workload: true }).action(action)],
]
const median = samples => [...samples].sort((a, b) => a - b)[Math.floor(samples.length / 2)]
const construct = (factory, n) => {
    const start = performance.now()
    for (let i = 0; i < n; i++) factory()
    return (performance.now() - start) / n
}
const dispatch = async (cmd, n) => {
    const start = performance.now()
    for (let i = 0; i < n; i++) await cmd.handle(bot, message(), conn, '!')
    return (performance.now() - start) / n
}
for (const [, factory] of factories) construct(factory, 1000)
const construction = factories.map(() => []), execution = factories.map(() => [])
for (let round = 0; round < 5; round++) for (let offset = 0; offset < factories.length; offset++) {
    const i = (round + offset) % factories.length
    construction[i].push(construct(factories[i][1], 5000))
}
const commands = factories.map(([, factory]) => factory())
const beforeDispatch = expansions
for (const command of commands) await dispatch(command, 2000)
for (let round = 0; round < 5; round++) for (let offset = 0; offset < commands.length; offset++) {
    const i = (round + offset) % commands.length
    execution[i].push(await dispatch(commands[i], 10000))
}
assert.equal(expansions, beforeDispatch, 'Macro factory must not execute during dispatch')
console.log(`Node ${process.version}; equivalent guard, schema, resolve, authorization and action; 5,000 constructions and 10,000 dispatches per round; no network`)
for (let i = 0; i < factories.length; i++) console.log(JSON.stringify({
    workload: factories[i][0], constructionMedianMs: +median(construction[i]).toFixed(5), dispatchMedianMs: +median(execution[i]).toFixed(5),
}))
console.log(JSON.stringify({ measuredMacroDispatches: 52000, dispatchExpansions: expansions - beforeDispatch }))
