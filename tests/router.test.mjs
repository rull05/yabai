import { fixtureTransport } from './helpers/transport.mjs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Command, Yabai, YabaiMessage } from 'yabai'
import { CommandRegistry } from '../packages/yabai/dist/yabai/command-registry.js'

const logger = { info() {}, warn() {}, error() {} }
const conn = { logger }
const message = (text, kind = 'private') => ({
  text, kind, mentions: [],
  async reply() {},
  clone(overrides = {}) { return { ...this, ...overrides } },
})
const fixture = (...commands) => {
  const registry = new CommandRegistry(logger)
  for (const cmd of commands) registry.register(cmd)
  return registry
}
const names = (registry, text, prefix = '!') => registry.resolve(text, prefix).map(cmd => cmd.meta.name)

// Assertions compare actual dispatch results, not only index membership.
async function dispatch(registry, text, prefix, indexed, kind = 'private') {
  const candidates = indexed ? registry.resolve(text, prefix) : [...registry.commands.values()].map(e => e.cmd)
  const results = await Promise.all(candidates.map(async cmd => {
    const matched = await cmd.handle({}, message(text, kind), conn, prefix)
    return matched && [cmd.meta.name, matched.used, matched.query, [...matched.args], [...matched.match]]
  }))
  return results.filter(Boolean)
}

test('exact routing, case sensitivity, aliases, collisions and registration order', () => {
  const registry = fixture(new Command().name('ping').alias('p', 'p'), new Command().name('p'), new Command().name('P'), new Command().name('a+b'))
  assert.deepEqual(names(registry, '!p'), ['ping', 'p'])
  assert.deepEqual(names(registry, '!P'), ['P'])
  assert.deepEqual(names(registry, '!a+b'), ['a+b'])
  assert.deepEqual(names(registry, '!ab'), [])
  assert.deepEqual(names(registry, 'ordinary chat'), [])
  assert.deepEqual(names(registry, '!  ping\tfoo'), ['ping'])
})

test('prefix groups use longest matching prefix, not every matching prefix', () => {
  const registry = fixture(new Command().name('!ping'), new Command().name('ping'), new Command().name('local').prefix(['!', '!!']), new Command().name('bare').prefix(false))
  assert.deepEqual(names(registry, '!!ping', ['!', '!!']), ['ping'])
  assert.deepEqual(names(registry, '!!local'), ['local'])
  assert.deepEqual(names(registry, '  bare'), ['bare'])
  assert.deepEqual(names(registry, 'ping', ''), ['ping'])
  assert.deepEqual(names(registry, 'ping', []), [])
  assert.deepEqual(names(registry, '!', ['!', '']), [])
})

test('fluent and direct metadata mutations invalidate the index', () => {
  const cmd = new Command().name('old')
  const registry = fixture(cmd)
  assert.deepEqual(names(registry, '!old'), ['old'])
  cmd.name('new').alias('n')
  assert.deepEqual(names(registry, '!old'), [])
  assert.deepEqual(names(registry, '!n'), ['new'])
  cmd.prefix('$')
  assert.deepEqual(names(registry, '!new'), [])
  assert.deepEqual(names(registry, '$new'), ['new'])
  cmd.meta.prefix = '%'
  assert.deepEqual(names(registry, '$new'), [])
  assert.deepEqual(names(registry, '%new'), ['new'])
  cmd.meta.pattern = /^custom$/i
  assert.deepEqual(names(registry, '%CUSTOM'), ['new'])
})

test('local and global prefix arrays honor mutation after dispatch', async () => {
  const local = ['!', '!!'], global = ['#']
  const registry = fixture(new Command().name('local').prefix(local).action(() => {}), new Command().name('global').action(() => {}))
  assert.equal((await dispatch(registry, '!!local', global, true)).length, 1)
  assert.equal((await dispatch(registry, '#global', global, true)).length, 1)
  local.splice(0, 2, '$'); global[0] = '%'
  assert.deepEqual(names(registry, '!!local', global), [])
  assert.equal((await dispatch(registry, '$local', global, true)).length, 1)
  assert.deepEqual(names(registry, '#global', global), [])
  assert.equal((await dispatch(registry, '%global', global, true)).length, 1)
})

test('custom regex, regex exposure and replacement metadata use conservative fallback', async () => {
  const cmd = new Command().name('named').action(() => {})
  const registry = fixture(cmd)
  assert.deepEqual(names(registry, '!other'), [])
  const pattern = cmd.meta.pattern
  pattern.compile(/^other$/i)
  assert.equal((await dispatch(registry, '!OTHER', '!', true)).length, 1)
  const meta = { ...cmd.meta, pattern: /^first$/ }
  cmd.meta = meta
  assert.equal(cmd.meta, meta)
  assert.ok(Object.keys(cmd).includes('meta'))
  assert.equal((await dispatch(registry, '!first', '!', true)).length, 1)
  meta.pattern = /^second$/
  assert.equal((await dispatch(registry, '!second', '!', true)).length, 1)
  cmd.name('safe').alias('s')
  meta.pattern = /^third$/
  assert.equal((await dispatch(registry, '!third', '!', true)).length, 1)
})

test('hears hooks added after indexing or through composition still run and can consume', async () => {
  const events = []
  const cmd = new Command().name('ping').action(() => { events.push('action') })
  const registry = fixture(cmd)
  assert.deepEqual(names(registry, 'chat'), [])
  cmd.hears(msg => { events.push(msg.text); return true })
  await dispatch(registry, 'chat', '!', true)
  await dispatch(registry, '!ping', '!', true)
  assert.deepEqual(events, ['chat', '!ping'])
  const composed = new Command().name('composed')
  registry.register(composed)
  names(registry, 'chat')
  composed.use(new Command().hears(() => { events.push('plugin'); return false }))
  await dispatch(registry, 'chat', '!', true)
  assert.ok(events.includes('plugin'))
})

test('subclasses with custom handle are never excluded', async () => {
  let calls = 0
  class Special extends Command { async handle() { calls++ } }
  const registry = fixture(new Special().name('special'))
  await dispatch(registry, 'unrelated', '!', true)
  assert.equal(calls, 1)
})

test('registry replacement, removal, direct Map operations and mutable entries', () => {
  const original = new Command().name('ping').alias('old')
  const registry = new CommandRegistry(logger)
  registry.register(original, 'old.ts')
  assert.deepEqual(names(registry, '!old'), ['ping'])
  registry.register(new Command().name('ping').alias('new'), 'new.ts')
  assert.deepEqual(names(registry, '!old'), [])
  assert.deepEqual(names(registry, '!new'), ['ping'])
  registry.commands.get('ping').cmd = new Command().name('replacement')
  assert.deepEqual(names(registry, '!new'), [])
  assert.deepEqual(names(registry, '!replacement'), ['replacement'])
  assert.equal(registry.removeCommand('new.ts'), true)
  assert.deepEqual(names(registry, '!replacement'), [])
  const external = { cmd: new Command().name('direct') }
  registry.commands.set('direct', external)
  assert.deepEqual(names(registry, '!direct'), ['direct'])
  external.cmd = new Command().name('changed')
  assert.deepEqual(names(registry, '!changed'), ['changed'])
  registry.commands.delete('direct')
  assert.deepEqual(names(registry, '!changed'), [])
  registry.register(original)
  names(registry, '!ping')
  registry.commands.clear()
  assert.deepEqual(names(registry, '!ping'), [])
})

test('hot reload invalidates old routing keys and retains old commands on invalid exports', async () => {
  const registry = new CommandRegistry(logger)
  const dir = await mkdtemp(join(tmpdir(), 'yabai-router-'))
  const file = join(dir, 'cmd.mjs')
  const commandUrl = new URL('../packages/yabai/dist/command/command.js', import.meta.url).href
  const source = (name, alias) => `import { Command } from ${JSON.stringify(commandUrl)}; export const cmd = new Command().name(${JSON.stringify(name)}).alias(${JSON.stringify(alias)});`
  try {
    await writeFile(file, source('first', 'f'))
    await registry.loadCommand(file)
    assert.deepEqual(names(registry, '!f'), ['first'])
    await writeFile(file, 'export const invalid = ;')
    await assert.rejects(registry.reloadCommand(file))
    assert.deepEqual(names(registry, '!f'), ['first'])
    await writeFile(file, source('second', 's'))
    await registry.reloadCommand(file)
    assert.deepEqual(names(registry, '!f'), [])
    assert.deepEqual(names(registry, '!s'), ['second'])
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('differential dispatch matches full scan across names, aliases, regex, scope and subcommands', async () => {
  const commands = [
    new Command().name('ping').alias('p').action(() => {}),
    new Command().name('p').prefix(false).action(() => {}),
    new Command().name('root').mount(new Command().name('child').action(() => {})).action(() => {}),
    new Command().name('group').scope('group').action(() => {}),
    new Command().name('regex').action(() => {}),
    new Command().name('listen').hears(() => false).action(() => {}),
    new Command().name('local').prefix(['?', '??']).action(() => {}),
  ]
  commands[4].meta.pattern = /^(r)(\d+)$/i
  const registry = fixture(...commands)
  const inputs = ['', ' ', 'ping', '!ping', '!!ping', '! p', 'p', '!P', '!root child  hello world', '!root  child\tfoo', '!root x', '!group', '!R23 arg', '??local', '?local', '!listen', 'chat']
  for (const prefix of ['', '!', ['!', '!!'], ['!', ''], []]) {
    for (const text of inputs) {
      for (const kind of ['private', 'group']) {
        assert.deepEqual(await dispatch(registry, text, prefix, true, kind), await dispatch(registry, text, prefix, false, kind), JSON.stringify({ text, prefix, kind }))
      }
    }
  }
})

test('Yabai.handle dispatches only candidates and honors onMessage edits', async () => {
  const bot = new Yabai({ transport: fixtureTransport() }).useLogger(logger).usePrefix('!')
  let actions = 0, clones = 0, hears = 0
  for (let i = 0; i < 100; i++) bot.register(new Command().name(`cmd${i}`).action(() => { actions++ }))
  bot.register(new Command().name('listener').hears(() => { hears++; return false }))
  bot.onMessage(msg => { msg.text = '!cmd42' })
  const originalClone = YabaiMessage.prototype.clone
  YabaiMessage.prototype.clone = function (...args) { clones++; return originalClone.apply(this, args) }
  try {
    await bot.handle({ key: { remoteJid: '12345@s.whatsapp.net', id: 'test' }, message: { conversation: 'original' } }, conn)
    assert.equal(actions, 1)
    assert.equal(hears, 1)
    // One clone per candidate plus one for the matched command's redirect context.
    assert.equal(clones, 3)
  } finally { YabaiMessage.prototype.clone = originalClone }
})
