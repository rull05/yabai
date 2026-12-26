import { performance } from 'node:perf_hooks'
import { Command } from 'yabai'
import { CommandRegistry } from '../packages/yabai/dist/yabai/command-registry.js'

const logger = { info() {}, warn() {}, error() {} }
const conn = { logger }
const prefix = '!'
const cloneMessage = text => ({ text, kind: 'private', mentions: [], clone(overrides = {}) { return { ...this, ...overrides } } })

async function sample(registry, texts, iterations, indexed) {
  let visits = 0
  const start = performance.now()
  for (let i = 0; i < iterations; i++) {
    const text = texts[i % texts.length]
    const msg = cloneMessage(text)
    const commands = indexed ? registry.resolve(text, prefix) : [...registry.commands.values()].map(({ cmd }) => cmd)
    visits += commands.length
    await Promise.all(commands.map(cmd => cmd.handle({}, msg.clone(), conn, prefix)))
  }
  return { ms: (performance.now() - start) / iterations, visits: visits / iterations }
}

console.log(`Node ${process.version}; synthetic private messages; half exact hits, half misses; 5 hears commands`)
console.log('Includes candidate selection, cloning, matching and no-op execution; excludes network, startup and index rebuild.')
for (const size of [100, 1000, 10000]) {
  const registry = new CommandRegistry(logger)
  for (let i = 0; i < size; i++) registry.register(new Command().name(`cmd${i}`).alias(`c${i}`).action(() => {}))
  for (let i = 0; i < 5; i++) registry.register(new Command().name(`hears${i}`).hears(() => false))
  const texts = [`!cmd${size - 1} argument`, 'ordinary chat', `!c${size - 1}`, '!missing']
  registry.resolve(texts[0], prefix)
  await sample(registry, texts, 40, false)
  await sample(registry, texts, 40, true)
  const iterations = size === 10000 ? 120 : 400
  const full = [], indexed = []
  for (let round = 0; round < 3; round++) {
    const order = round % 2 ? [true, false] : [false, true]
    for (const mode of order) (mode ? indexed : full).push(await sample(registry, texts, iterations, mode))
  }
  const median = values => [...values].sort((a, b) => a.ms - b.ms)[1]
  const a = median(full), b = median(indexed)
  console.log(JSON.stringify({ commands: size + 5, iterationsPerRound: iterations, fullScanVisits: a.visits, indexedVisits: b.visits, fullScanMs: +a.ms.toFixed(4), indexedMs: +b.ms.toFixed(4), speedup: +(a.ms / b.ms).toFixed(1) }))
}
