import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Command, Yabai } from 'yabai'
import { fixtureTransport } from './helpers/transport.mjs'

function logger(calls) {
    return { level: 'info', child() { return this }, trace() {}, debug() {},
        info(...args) { calls.push(args) }, warn(...args) { calls.push(args) }, error(...args) { calls.push(args) } }
}

test('root and declaration-only Yabai instances default to silent logging', async () => {
    const plugin = new Yabai().command('ping', c => c.action('pong'))
    const app = new Yabai({ transport: fixtureTransport() }).use(plugin)
    assert.equal(plugin.logger.level, 'silent')
    assert.equal(app.logger.level, 'silent')
    await app.prepare()
    assert.ok(app.commands.has('ping'))
})

test('explicit logging covers standalone and composed registration and group metadata errors', async () => {
    const calls = []
    const app = new Yabai({ transport: fixtureTransport() }).useLogger(logger(calls))
    app.register(new Command().name('ping').action('pong'))
    assert.deepEqual(calls.shift(), ['Registering command ping'])
    await app.ensureTransportGroup('123@g.us', { async groupMetadata() { throw new Error('fixture') } })
    assert.equal(calls.shift()[1], 'Failed to fetch group metadata')
    const composed = new Yabai({ transport: fixtureTransport() }).useLogger(logger(calls))
        .use(new Yabai().command('pong', c => c.action('ping')))
    await composed.prepare()
    assert.deepEqual(calls.shift(), ['Registering command pong'])
    assert.equal(calls.length, 0)
})
