import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Command, t, ValidationError, parseFlags } from '../dist/index.js'

const conn = { logger: { warn() {}, error({ err }) { throw err } } }
const message = (text, mentions = []) => ({
  text, kind: 'private', mentions, quoted: null, replies: [],
  async reply(value) { this.replies.push(value) },
  clone(overrides = {}) { return { ...this, ...overrides } },
})
const execute = (cmd, msg) => cmd.handle({}, msg, conn, '!')

test('command validation uses defaults through schema, supplies undefined, and rejects invalid defaults', async () => {
  let calls = 0
  const command = new Command().name('run')
    .options({ count: t.int().min(1).default(2), verbose: t.boolean(), enabled: t.boolean().default(false) })
    .arguments({ input: t.string().default('fallback'), flag: t.boolean() })
    .action(ctx => {
      calls++
      assert.deepEqual(ctx.options, { count: 2, verbose: undefined, enabled: false })
      assert.equal(ctx.args.input, 'fallback')
      assert.equal(ctx.args.flag, undefined)
    })
  await execute(command, message('!run'))
  assert.equal(calls, 1)
  const broken = new Command().name('bad').options({ count: t.int().min(1).default(0) })
    .onError((_, error) => { assert.ok(error instanceof ValidationError); assert.deepEqual(error.errors[0].path, ['options', 'count']) })
    .action(() => { assert.fail('invalid default reached action') })
  await execute(broken, message('!bad'))
})

test('command validation reports structured field paths for multiple errors and stops action', async () => {
  let seen = false
  const cmd = new Command().name('run').options({ count: t.int().required(), kind: t.literal('a', 'b') })
    .onError((_, error) => {
      seen = true
      assert.ok(error instanceof ValidationError)
      assert.deepEqual(error.errors.map(({ path, code }) => [path, code]), [[['options', 'count'], 'required'], [['options', 'kind'], 'literal']])
    }).action(() => assert.fail('invalid command executed'))
  await execute(cmd, message('!run --kind c'))
  assert.equal(seen, true)
})

test('schema registration rejects collisions atomically across groups and composition', () => {
  const cmd = new Command().options({ count: t.int().alias('c') }).arguments({ word: t.string() })
  assert.throws(() => cmd.options({ valid: t.string(), c: t.string() }), /Duplicate/)
  assert.deepEqual([...cmd.meta.options.keys()], ['count'])
  assert.throws(() => cmd.options({ other: t.string().alias('c') }), /Duplicate/)
  assert.throws(() => cmd.arguments({ length: t.int() }), /Invalid/)
  assert.throws(() => cmd.arguments({ word: t.int() }), /Duplicate/)
  assert.throws(() => cmd.use(new Command().options({ count: t.string() })), /Duplicate/)
  assert.deepEqual([...cmd.meta.arguments.keys()], ['word'])
})

test('flag parser rejects missing non-boolean values and handles negative decimals', () => {
  const options = { count: t.int(), value: t.float().alias('v'), verbose: t.boolean() }
  assert.match(parseFlags('--count --verbose', options).errors[0], /Missing value/)
  assert.match(parseFlags('-vc', { ...options, count: t.int().alias('c') }).errors[0], /Missing value/)
  assert.equal(parseFlags('-v -.5', options).flags.value, '-.5')
  assert.equal(parseFlags('-v=-.5', options).flags.value, '-.5')
  assert.equal(parseFlags('-v=1e-3', options).flags.value, '1e-3')
  assert.equal(parseFlags('--verbose', options).flags.verbose, true)
  assert.match(parseFlags('', { a: t.string().alias('b'), b: t.string() }).errors[0], /Duplicate/)
})

test('user command arguments and options share context but not implicit fallback', async () => {
  const sender = { id: '123@lid' }
  let calls = 0
  const cmd = new Command().name('run').options({ target: t.user().required() })
    .arguments({ recipient: t.user().fromContext().required() })
    .action(ctx => { calls++; assert.equal(ctx.options.target, sender); assert.equal(ctx.args.recipient, sender) })
    .onError((_, error) => assert.match(error.message, /--target/))
  await execute(cmd, message('!run --target @123', [sender]))
  await execute(cmd, message('!run', [sender]))
  assert.equal(calls, 1)
})
