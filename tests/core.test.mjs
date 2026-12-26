import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Command, t, parseFlags, validateOption } from 'yabai'
import { CommandRegistry } from '../packages/yabai/dist/yabai/command-registry.js'
import { mergeDeep, isPlainObject } from '../packages/yabai/dist/utils/index.js'
import { sortPrefixesDesc, buildPrefixCacheKey } from '../packages/yabai/dist/command/prefix.js'

const logger = { info() {}, warn() {}, error() {} }
const conn = { logger }
const message = (text, kind = 'private') => ({
  text, kind, mentions: [], replies: [],
  async reply(value) { this.replies.push(value) },
  clone(overrides = {}) { return { ...this, ...overrides } },
})
const execute = (cmd, msg, prefix = '') => cmd.handle({}, msg, conn, prefix)

test('end of flags, equals, negatives and boolean positional arguments', () => {
  const result = parseFlags('--verbose item --count -5 --url=a=b -- -x', {
    verbose: t.boolean(), count: t.int(), url: t.string(),
  })
  assert.deepEqual({ ...result.flags }, { verbose: true, count: '-5', url: 'a=b' })
  assert.deepEqual(result.rest, ['item', '-x'])
  assert.deepEqual(result.errors, [])
  assert.deepEqual(parseFlags('--', {}).rest, [])
})

test('unknown and unsafe flags are reported without prototype mutation', () => {
  const result = parseFlags('--unknown --__proto__=bad --=bad', {})
  assert.equal(result.errors.length, 3)
  assert.equal(Object.getPrototypeOf(result.flags), null)
})

test('aliases and boolean clusters', () => {
  const result = parseFlags('-vn -4 --verbose=false', {
    verbose: t.boolean().alias('v'), number: t.int().alias('n'),
  })
  assert.deepEqual({ ...result.flags }, { verbose: 'false', number: '-4' })
})

test('longest prefixes first, empty prefix and collision-safe cache keys', () => {
  assert.deepEqual(sortPrefixesDesc(['', '!', '!!', '!']), ['!!', '!', ''])
  assert.notEqual(buildPrefixCacheKey(['a\0b']), buildPrefixCacheKey(['a', 'b']))
})

test('prefixless command and whitespace-aware nested command context', async () => {
  const child = new Command().name('child').decorate('marker', 42).state('value', 7)
    .action(ctx => { assert.equal(ctx.marker, 42); assert.equal(ctx.store.value, 7); assert.equal(ctx.query, 'hello'); return 'ok' })
  const root = new Command().name('root').mount(child)
  const msg = message('root   child   hello')
  await execute(root, msg)
  assert.deepEqual(msg.replies, [{ text: 'ok' }])
})

test('scope is enforced for hears, action, and redirects', async () => {
  let called = 0
  const target = new Command().name('group').scope('group').hears(() => { called++; return false }).action(() => { called++ })
  await execute(target, message('group'))
  const root = new Command().name('root').action(ctx => ctx.redirect(target))
  await execute(root, message('root'))
  assert.equal(called, 0)
  await execute(target, message('group', 'group'))
  assert.equal(called, 2)
})

test('before-action response stops handler and after hook', async () => {
  let actions = 0, after = 0
  const cmd = new Command().name('guarded').onBeforeAction(() => 'denied')
    .action(() => { actions++ }).onAfterAction(() => { after++ })
  const msg = message('guarded')
  await execute(cmd, msg)
  assert.deepEqual(msg.replies, [{ text: 'denied' }])
  assert.equal(actions, 0)
  assert.equal(after, 0)
})

test('required options, composed option groups, and positional boolean', async () => {
  const cmd = new Command().name('flags')
    .options({ count: t.int().required() }).options({ verbose: t.boolean() })
    .arguments({ enabled: t.boolean() }).onError((ctx, error) => error.message)
    .action(ctx => `${ctx.options.count}/${ctx.options.verbose}/${ctx.args.enabled}`)
  const invalid = message('flags true')
  await execute(cmd, invalid)
  assert.match(invalid.replies[0].text, /--count: Value is required/)
  const valid = message('flags --count -2 --verbose true false')
  await execute(cmd, valid)
  assert.deepEqual(valid.replies, [{ text: '-2/true/false' }])
})

test('command composition preserves routing identity and scope', async () => {
  const extension = new Command().decorate('marker', 42)
  const cmd = new Command().name('test').scope('group').use(extension).action(ctx => String(ctx.marker))
  assert.equal(cmd.meta.name, 'test')
  assert.equal(cmd.meta.scope, 'group')
  const msg = message('test', 'group')
  await execute(cmd, msg)
  assert.deepEqual(msg.replies, [{ text: '42' }])
})

test('merge preserves class instances and ignores prototype keys', () => {
  const date = new Date()
  assert.equal(isPlainObject(date), false)
  assert.equal(mergeDeep({ cache: {} }, { cache: date }).cache, date)
  const result = mergeDeep({}, JSON.parse('{"__proto__":{"polluted":true}}'))
  assert.equal(result.polluted, undefined)
  assert.equal({}.polluted, undefined)
})

test('registry atomically replaces multiple exports and removes stale names', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'yabai-registry-'))
  const file = join(dir, 'commands.mjs')
  const registry = new CommandRegistry(logger)
  const commandUrl = new URL('../packages/yabai/dist/command/command.js', import.meta.url).href
  const source = names => `import { Command } from ${JSON.stringify(commandUrl)};\n` + names.map((n,i) => `export const cmd${i} = new Command().name(${JSON.stringify(n)});`).join('\n')
  try {
    await writeFile(file, source(['one', 'two']))
    await registry.loadCommand(file)
    assert.deepEqual([...registry.commands.keys()], ['one', 'two'])
    await writeFile(file, source(['three', 'three']))
    await assert.rejects(registry.reloadCommand(file), /Duplicate/)
    assert.deepEqual([...registry.commands.keys()], ['one', 'two'])
    await writeFile(file, source(['three']))
    await registry.reloadCommand(file)
    assert.deepEqual([...registry.commands.keys()], ['three'])
    assert.equal(registry.removeCommand(file), true)
    assert.equal(registry.commands.size, 0)
  } finally { await rm(dir, { recursive: true, force: true }) }
})
