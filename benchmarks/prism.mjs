import { fixtureTransport } from '../tests/helpers/transport.mjs'
import { performance } from 'node:perf_hooks'
import assert from 'node:assert/strict'
import { Command, Yabai } from '../dist/index.js'

const jid = '12345@g.us', user = '123@lid', bot = '456@lid'
const logger = { info() {}, warn() {}, error({ err }) { throw err }, trace() {}, debug() {}, child() { return this } }
const raw = text => ({ key: { remoteJid: jid, participant: user, id: 'bench' }, message: { conversation: text } })
function fixture(mode) {
    let fetches = 0, replies = 0
    const app = new Yabai({ transport: fixtureTransport() }).useLogger(logger).usePrefix('!').useContextMode(mode).compile()
    const conn = { logger, user: { id: '456@s.whatsapp.net', lid: bot }, async groupMetadata(id) {
        fetches++
        return { id, subject: 'Group', participants: [{ id: user, lid: user, phoneNumber: '123@s.whatsapp.net', admin: 'admin' }, { id: bot, lid: bot, phoneNumber: '456@s.whatsapp.net', admin: 'admin' }] }
    }, async sendMessage(id, content) {
        replies++
        return { key: { remoteJid: id, fromMe: true, participant: bot, id: 'reply' }, message: { conversation: content.text } }
    } }
    app.register(new Command().name('ping').action('pong'))
    app.register(new Command().name('members').requires('groupMetadata').action(ctx => String(ctx.chat.participants().length)))
    return { app, conn, get fetches() { return fetches }, get replies() { return replies } }
}
async function sample(f, input, cold, count) {
    const previous = f.fetches, replies = f.replies
    const start = performance.now()
    for (let i = 0; i < count; i++) {
        if (cold) f.app.caches.groups.delete(jid)
        await f.app.handle(raw(input), f.conn)
    }
    return { us: (performance.now() - start) / count * 1000, requests: f.fetches - previous, replies: f.replies - replies }
}
const count = 10000, rounds = 5
console.log(`Node ${process.version}; median microseconds per synthetic incoming group message; ${rounds} rounds of ${count}; no real network latency`)
for (const [name, input] of [['unmatched', 'ordinary text'], ['ping', '!ping'], ['members', '!members']]) {
    if (process.argv[2] && process.argv[2] !== name) continue
    for (const cold of [true, false]) {
        const fixtures = { eager: fixture('eager'), prism: fixture('prism') }
        const results = { eager: [], prism: [] }
        for (const f of Object.values(fixtures)) {
            // Warm the actual metadata cache even if the workload does not require it.
            await f.app.handle(raw('!members'), f.conn)
            await sample(f, input, cold, 1000)
        }
        for (let round = 0; round < rounds; round++) for (const mode of round % 2 ? ['prism', 'eager'] : ['eager', 'prism']) {
            const result = await sample(fixtures[mode], input, cold, count)
            assert.equal(result.replies, name === 'unmatched' ? 0 : count)
            assert.equal(result.requests, cold && (mode === 'eager' || name === 'members') ? count : 0)
            results[mode].push(result)
        }
        const median = mode => +results[mode].map(x => x.us).sort((a,b) => a-b)[Math.floor(rounds/2)].toFixed(3)
        console.log(JSON.stringify({ name, cache: cold ? 'cold' : 'warm', eagerUs: median('eager'), prismUs: median('prism'), eagerRequests: results.eager[0].requests, prismRequests: results.prism[0].requests }))
    }
}
