import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Command, t } from '../dist/index.js'

const logger = { info() {}, warn() {}, error(details) { throw details.err ?? new Error('Unexpected error') } }
const conn = { logger }
const message = (text, kind = 'private') => ({
  text, kind, mentions: [], replies: [],
  async reply(value) { this.replies.push(value) },
  clone(overrides = {}) { return { ...this, ...overrides } },
})
const execute = (cmd, msg) => cmd.handle({}, msg, conn, '!')

test('state is shared across executions; composed store identity and referenced values are preserved', async () => {
  const cache = new Map()
  const extension = new Command().state('cache', cache).state('count', 2)
    .derive(ctx => ({ started: ctx.store.count }))
  const command = new Command().name('counter').state('own', 0)
  const store = command.store
  command.use(extension).options({ increment: t.int().default(1) })
    .resolve(ctx => ({ next: ctx.started + ctx.options.increment }))
    .action(ctx => { ctx.store.own++; ctx.store.count = ctx.next; ctx.store.cache.set('value', ctx.next) })
  await execute(command, message('!counter --increment 3'))
  await execute(command, message('!counter'))
  assert.equal(command.store, store)
  assert.equal(command.store.count, 6)
  assert.equal(command.store.own, 2)
  assert.equal(extension.store.count, 2)
  assert.equal(cache.get('value'), 6)
})

test('invalid static keys and composition collisions fail before mutation', () => {
  const command = new Command().name('root').state('count', 1).decorate('marker', 'root')
  for (const key of ['reply', 'store', 'result', 'kind', 'constructor', '__proto__', '']) {
    assert.throws(() => command.decorate(key, 1), /Reserved/)
  }
  assert.throws(() => command.decorate('marker', 2), /Duplicate/)
  assert.throws(() => command.state('count', 2), /Duplicate/)
  assert.throws(() => command.state('__proto__', {}), /unsafe/)
  assert.throws(() => command.use(new Command().state('count', 3).decorate('newField', 1)), /Duplicate/)
  assert.equal(command.decorator.newField, undefined)
  assert.equal(command.store.count, 1)
  assert.throws(() => command.merge(new Command().decorate('marker', 3).state('other', 1)), /Duplicate/)
  assert.equal(command.store.other, undefined)
})

test('dynamic context collisions are reported before action, with no partial additions', async () => {
  const errors = []
  let calls = 0
  const cmd = new Command().name('run').decorate('label', 'original')
    .derive(() => ({ safe: 1, label: 'override' }))
    .action(() => { calls++ })
    .onError((ctx, err) => { errors.push(err.message); assert.equal(ctx.safe, undefined); assert.equal(ctx.label, 'original') })
  await execute(cmd, message('!run'))
  assert.match(errors[0], /Duplicate/)
  assert.equal(calls, 0)
  const protectedCommand = new Command().name('run').resolve(() => ({ sender: {} }))
    .action(() => { calls++ }).onError((_, err) => errors.push(err.message))
  await execute(protectedCommand, message('!run'))
  assert.match(errors[1], /Reserved/)
  assert.equal(calls, 0)
})

test('derive and resolve reject non-plain results and symbol keys', async () => {
  for (const [method, value] of [['derive', null], ['resolve', []], ['resolve', new Date()], ['derive', { [Symbol()]: 1 }]]) {
    let error
    const cmd = new Command().name('run')[method](() => value)
      .action(() => assert.fail('invalid context must not execute'))
      .onError((_, err) => { error = err })
    await execute(cmd, message('!run'))
    assert.ok(error instanceof TypeError)
  }
})

test('stage ordering, partial error context and before-action priority', async () => {
  const cmd = new Command().name('run').options({ count: t.int().required() })
    .derive(ctx => { assert.equal(ctx.options.count, undefined); return { derived: true } })
    .resolve(ctx => ({ resolved: ctx.options.count + 1 }))
    .onBeforeAction(ctx => assert.equal(ctx.resolved, 3), 10)
    .onError(ctx => { assert.equal(ctx.derived, true); assert.equal(ctx.resolved, undefined) })
    .action(ctx => String(ctx.resolved))
  assert.throws(() => cmd.onBeforeAction(() => {}, 1), /priority/)
  const valid = message('!run --count 2')
  await execute(cmd, valid)
  assert.deepEqual(valid.replies, [{ text: '3' }])
  const invalid = message('!run')
  await execute(cmd, invalid)
  assert.deepEqual(invalid.replies, [])
})

test('scope narrowing, mount collision, callback scope and readonly child snapshots', async () => {
  const parent = new Command().name('root').scope('group')
    .mount(child => child.name('child').action(ctx => ctx.kind))
  const child = parent.getSubcommands().child
  assert.equal(child.meta.scope, 'group')
  assert.ok(Object.isFrozen(parent.getSubcommands()))
  assert.throws(() => parent.scope('all'), /scope/)
  assert.throws(() => parent.mount(new Command().name('private').scope('private').action('no')), /scope/)
  assert.throws(() => parent.mount(new Command().name('child').scope('group').action('no')), /Duplicate/)
  const msg = message('!root child', 'group')
  await execute(parent, msg)
  assert.deepEqual(msg.replies, [{ text: 'group' }])
})

test('redirects tokenize new queries and cannot replace trusted context', async () => {
  let calls = 0
  const target = new Command().name('target').arguments({ word: t.string().required() })
    .action(ctx => { calls++; return ctx.args.word })
  const root = new Command().name('root').action(ctx => ctx.redirect(target, { query: 'new' }))
  const msg = message('!root old')
  await execute(root, msg)
  assert.deepEqual(msg.replies, [{ text: 'new' }])
  const invalid = new Command().name('bad').action(ctx => ctx.redirect(target, { store: {} }))
    .onError((_, err) => { assert.match(err.message, /Invalid redirect input/) })
  await execute(invalid, message('!bad'))
  assert.equal(calls, 1)
})
