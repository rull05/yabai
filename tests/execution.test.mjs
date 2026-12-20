import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Command, t } from '../dist/index.js'

const logger = { info() {}, warn() {}, error(details) { throw details.err ?? new Error('Unexpected command error') } }
const conn = { logger }
const message = (text, kind = 'private') => ({
  text, kind, mentions: [], replies: [],
  async reply(value) { this.replies.push(value) },
  clone(overrides = {}) { return { ...this, ...overrides } },
})
const execute = (command, msg, prefix = '!') => command.handle({}, msg, conn, prefix)

test('execution preserves hook priorities, validation, response order and after results', async () => {
  const order = []
  const command = new Command().name('run')
    .derive(() => { order.push('derive'); return { marker: 7 } })
    .options({ count: t.int().required() })
    .arguments({ word: t.string().required() })
    .resolve(ctx => { order.push('resolve'); return { label: `${ctx.marker}:${ctx.options.count}:${ctx.args.word}` } })
    .onBeforeAction(ctx => { order.push('before'); assert.equal(ctx.label, '7:2:hello') })
    .action(ctx => { order.push('first'); return [ctx.label, Promise.resolve('nested')] })
    .action(() => { order.push('second'); return 'second' })
    .onAfterAction(ctx => { order.push('after'); assert.equal(ctx.result.length, 2); return 'after' })
  const msg = message('!run --count 2 hello')
  await execute(command, msg)
  assert.deepEqual(order, ['derive', 'resolve', 'before', 'first', 'second', 'after'])
  assert.deepEqual(msg.replies, ['7:2:hello', 'nested', 'second', 'after'].map(text => ({ text })))
})

test('nested matching retains regex captures and consumed text', async () => {
  const leaf = new Command().name('leaf').decorate('marker', 'leaf').action(ctx => {
    assert.equal(ctx.command, leaf)
    assert.equal(ctx.marker, 'leaf')
    assert.equal(ctx.used.fullCommand, '!!R12 sub leaf')
    assert.equal(ctx.used.parent.command, 'R12')
    assert.equal(ctx.query, 'hello   world  ')
    assert.deepEqual(ctx.args, ['hello', 'world'])
    assert.deepEqual([...ctx.match], ['R12', '12'])
  })
  const root = new Command().name('root').mount(new Command().name('sub').action(() => {}).mount(leaf))
  root.meta.pattern = /^r(\d+)$/gi
  const match = await execute(root, message('!!R12\t sub  leaf\t hello   world  '), ['!', '!!'])
  assert.equal(match.subcommand, leaf)
  assert.equal(match.used.command, 'R12 sub leaf')
})

test('parallel dispatch isolates option parses and derived context', { timeout: 2000 }, async () => {
  let release
  const gate = new Promise(resolve => { release = resolve })
  let arrived = 0
  const command = new Command().name('parallel')
    .options({ count: t.int().required() }).options({ verbose: t.boolean() })
    .resolve(async ctx => {
      if (++arrived === 2) release()
      await gate
      return { label: `${ctx.options.count}:${ctx.options.verbose}:${ctx.query}` }
    })
    .action(ctx => ctx.label)
  const a = message('!parallel --count 1 --verbose alpha')
  const b = message('!parallel --count 2 --verbose=false beta')
  await Promise.all([execute(command, a), execute(command, b)])
  assert.deepEqual(a.replies, [{ text: '1:true:alpha' }])
  assert.deepEqual(b.replies, [{ text: '2:false:beta' }])
})

test('redirect constructs target context and parses new query, preserving protected overrides', async () => {
  const events = []
  class Custom extends Command {
    buildContext(...args) {
      events.push('build')
      return Object.assign(super.buildContext(...args), { extension: true })
    }
    async maybeResponse(ctx, result) {
      events.push(result)
      return super.maybeResponse(ctx, result)
    }
  }
  const target = new Custom().name('target').decorate('marker', 'target')
    .options({ count: t.int().required() })
    .action(ctx => {
      assert.equal(ctx.extension, true)
      assert.equal(ctx.command, target)
      assert.equal(ctx.marker, 'target')
      assert.equal(ctx.options.count, 9)
      return ['redirected', 'done']
    })
  const root = new Command().name('root').options({ count: t.int().required() })
    .action(ctx => ctx.redirect(target, { query: '--count 9', args: [] }))
  const msg = message('!root --count 2')
  await execute(root, msg)
  assert.deepEqual(msg.replies, [{ text: 'redirected' }, { text: 'done' }])
  assert.deepEqual(events, ['build', ['redirected', 'done'], 'redirected', 'done'])
})

test('errors normalize thrown values and stop subsequent action and after hooks', async () => {
  const events = []
  const command = new Command().name('fail')
    .action(() => { throw 'failure' })
    .action(() => { events.push('second') })
    .onAfterAction(() => { events.push('after') })
    .onError((ctx, error) => { assert.ok(error instanceof Error); events.push(error.message); return 'handled' })
  const msg = message('!fail')
  await execute(command, msg)
  assert.deepEqual(events, ['failure'])
  assert.deepEqual(msg.replies, [{ text: 'handled' }])
})

test('hears may mutate message before matching and cancellation remains local', async () => {
  const command = new Command().name('run')
    .hears(msg => { if (msg.text === 'stop') return true; msg.text = '!run' })
    .action(() => 'ran')
  const a = message('stop'), b = message('unmatched')
  assert.equal(await execute(command, a), undefined)
  assert.ok(await execute(command, b))
  assert.deepEqual(a.replies, [])
  assert.deepEqual(b.replies, [{ text: 'ran' }])
})
