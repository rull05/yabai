import { fixtureTransport } from '../tests/helpers/transport.mjs'
import assert from 'node:assert/strict'
import { performance } from 'node:perf_hooks'
import { Command, Yabai } from '../dist/index.js'

const logger = { info() {}, warn() {}, error: console.error, trace() {}, debug() {}, child() { return this } }
const app = new Yabai({ transport: fixtureTransport() }).useLogger(logger).usePrefix('!').useContextMode('prism')
const conn = { logger, user: { id: '999@s.whatsapp.net' } }
const capacity = 1024
let attempted = 0, overflow = 0, completed = 0
app.register(new Command().name('wait').requires('basic').action(async ({ conversation }) => {
    try {
        const reply = conversation.waitFor({ timeout: 10_000 })
        attempted++
        assert.equal(await reply, 'ok')
        completed++
    } catch (error) {
        if (error.message !== 'Conversation capacity exceeded') throw error
        overflow++
    }
}))
function dispatch(i, text) {
    return app.handle({ key: { remoteJid: '12@g.us', participant: (i + 1) + '@s.whatsapp.net', id: text + i }, message: { conversation: text } }, conn)
}
const start = performance.now()
const commands = Array.from({ length: capacity + 1 }, (_, i) => dispatch(i, '!wait'))
await new Promise(resolve => setImmediate(resolve))
assert.equal(attempted, capacity + 1)
assert.equal(overflow, 1)
assert.deepEqual(app.getConversationStats(), { sessions: capacity, waiters: capacity })
const ready = performance.now()
await Promise.all(Array.from({ length: capacity }, (_, i) => dispatch(i, 'ok')))
await Promise.all(commands)
assert.equal(completed, capacity)
assert.deepEqual(app.getConversationStats(), { sessions: 0, waiters: 0 })
console.log({ node: process.version, sessions: capacity, overflow, setupMs: ready - start, replyAndDrainMs: performance.now() - ready })
