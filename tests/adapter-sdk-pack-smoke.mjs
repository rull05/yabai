import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const workspace = process.cwd()
const consumer = await mkdtemp(join(tmpdir(), 'yabai-adapter-sdk-'))
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm'
const tsc = process.platform === 'win32' ? 'tsc.cmd' : 'tsc'
const run = (executable, args, cwd) => execFileSync(executable, args, {
    cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], timeout: 120_000,
})
const pack = path => JSON.parse(run(npm, ['pack', path, '--ignore-scripts', '--pack-destination', consumer, '--json'], workspace))[0]

try {
    const core = pack('./packages/yabai')
    const memory = pack('./packages/memory-adapter')
    const native = pack('./packages/baileys-adapter')
    const zapo = pack('./packages/zapo-adapter')
    assert.ok(zapo.files.some(file => file.path === 'dist/index.d.ts'))
    assert.ok(zapo.files.some(file => file.path === 'dist/index.js'))
    assert.ok(zapo.files.every(file => !file.path.startsWith('src/')))
    const kit = pack('./packages/adapter-testkit')
    assert.ok(kit.files.some(file => file.path === 'index.d.mts'))
    assert.ok(kit.files.some(file => file.path === 'index.mjs'))
    assert.ok(kit.files.some(file => file.path === 'LICENSE'))
    assert.ok(memory.files.some(file => file.path === 'dist/index.d.ts'))
    assert.ok(memory.files.some(file => file.path === 'LICENSE'))
    assert.ok(memory.files.every(file => !file.path.startsWith('src/')))
    assert.ok(native.files.some(file => file.path === 'dist/index.d.ts'))
    assert.ok(native.files.some(file => file.path === 'LICENSE'))
    assert.ok(native.files.every(file => !/^dist\/(conversation|command|transport|yabai|baileys\/adapter)/.test(file.path)))
    const manifest = JSON.parse(await readFile(join(workspace, 'package.json'), 'utf8'))
    await writeFile(join(consumer, 'package.json'), JSON.stringify({
        private: true, type: 'module',
        dependencies: {
            yabai: 'file:' + core.filename,
            [memory.name]: 'file:' + memory.filename,
            [kit.name]: 'file:' + kit.filename,
            '@types/node': manifest.devDependencies['@types/node'],
        },
    }))
    run(npm, ['install', '--ignore-scripts', '--omit=optional', '--no-audit', '--no-fund'], consumer)
    await writeFile(join(consumer, 'ping.mjs'), `
import { Yabai } from 'yabai'
export const ping = new Yabai().command('ping', c => c.action('pong'))
`)
    await writeFile(join(consumer, 'smoke.mjs'), `
import assert from 'node:assert/strict'
import { ping } from './ping.mjs'
import { createRequire } from 'node:module'
import { MemoryAdapter } from '@yabaijs/memory-adapter'
import { Yabai } from 'yabai'
const require = createRequire(import.meta.url)
for (const dependency of ['baileys', 'zapo-js', 'fluent-ffmpeg']) {
    assert.throws(() => require.resolve(dependency), { code: 'MODULE_NOT_FOUND' })
}
const adapter = new MemoryAdapter({ identity: { id: '9@lid' } })
const app = new Yabai({ transport: adapter }).usePrefix('!').use(ping)
await app.run()
try {
    await adapter.receive({ id: 'in', sender: { id: '1@lid' }, chatId: '1@lid', text: '!ping' })
    assert.equal(adapter.drainOutbox()[0].text, 'pong')
} finally { await app.stop() }
`)
    run(process.execPath, ['smoke.mjs'], consumer)
    await writeFile(join(consumer, 'conformance.mjs'), `
import { MemoryAdapter } from '@yabaijs/memory-adapter'
import { testTransportConformance } from '@yabaijs/adapter-testkit'
testTransportConformance('packed memory adapter', () => {
    const adapter = new MemoryAdapter({ identity: { id: '9@lid' } })
    return { adapter, receive: m => adapter.receive(m), receiveBatch: m => adapter.receiveBatch(m),
        drainOutbox: () => adapter.drainOutbox(), reaction: e => adapter.reaction(e),
        setGroup: g => adapter.setGroup(g) }
})
`)
    run(process.execPath, ['--test', 'conformance.mjs'], consumer)
    await writeFile(join(consumer, 'smoke.ts'), `
import { MemoryAdapter } from '@yabaijs/memory-adapter'
import { Yabai, t, type TransportAdapter } from 'yabai'
import { testTransportConformance, type TransportFixture } from '@yabaijs/adapter-testkit'
const fixture = (): TransportFixture => {
    const adapter = new MemoryAdapter({ identity: { id: '9@lid' } })
    return { adapter, receive: m => adapter.receive(m), receiveBatch: m => adapter.receiveBatch(m),
        drainOutbox: () => adapter.drainOutbox(), reaction: e => adapter.reaction(e), setGroup: g => adapter.setGroup(g) }
}
testTransportConformance('typed', fixture)
const adapter: TransportAdapter = new MemoryAdapter({ identity: { id: '9@lid' } })
export const plugin = new Yabai().decorate('label', 'pong').state('count', 0)
    .model({ input: t.int().required() })
    .extend(seed => seed.macro({ tagged: (tag: string) => ({ decorator: { tag } }) }))
export const nested = new Yabai().use(plugin)
export const app = new Yabai({ transport: adapter })
    .extend(seed => seed.macro({ marked: (mark: string) => ({ decorator: { mark } }) }))
    .use(nested)
    .command('ping', c => c.arguments({ number: 'input' }).configure({ tagged: 'x', marked: 'y' })
        .action(({ label, store, args, tag, mark }) => label + (store.count + args.number) + tag + mark))
`)
    run(tsc, ['--module', 'nodenext', '--strict', '--target', 'es2022', '--types', 'node', '--declaration', '--emitDeclarationOnly', 'smoke.ts'], consumer)
    const declaration = await readFile(join(consumer, 'smoke.d.ts'), 'utf8')
    assert.doesNotMatch(declaration, /(?:node_modules[\\/]|['"]yabai\/(?!transport['"]))/)
    // Verify the emitted module is consumable, not just that emit succeeded.
    await writeFile(join(consumer, 'downstream.ts'), `
import { Yabai, type TransportAdapter } from 'yabai'
import { plugin, app } from './smoke.js'
declare const adapter: TransportAdapter
export const downstream = new Yabai({ transport: adapter }).use(plugin)
    .command('check', c => c.action(({ label, store }) => {
        const text: string = label
        const count: number = store.count
        // @ts-expect-error plugin state remains typed after declaration emit
        store.count = 'bad'
        return text + count
    }))
const count: number = app.store.count
`)
    run(tsc, ['--module', 'nodenext', '--strict', '--target', 'es2022', '--types', 'node', '--declaration', '--emitDeclarationOnly', 'downstream.ts'], consumer)
    console.log('Packed memory adapter and core ran without native SDKs or fluent-ffmpeg')
    run(npm, ['install', '--ignore-scripts', '--no-audit', '--no-fund', 'file:' + zapo.filename], consumer)
    await writeFile(join(consumer, 'zapo.mjs'), `
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { registerHooks } from 'node:module'
import { setImmediate as tick } from 'node:timers/promises'
import { createTransport } from '@yabaijs/zapo-adapter'
import { Yabai } from 'yabai'
import { ping } from './ping.mjs'
const client = Object.assign(new EventEmitter(), {
    getState: () => ({ connected: false }),
    getCredentials: () => ({ meJid: '9@s.whatsapp.net', meLid: '99@lid' }),
    async connect() { this.emit('connection', { status: 'open', reason: 'connected', isLogout: false }) },
    async disconnect() {},
    auth: { async requestPairingCode() { return 'ABCD1234' } },
    message: { async send(chatId, body, options) { sent.push({ chatId, ...body, quoteId: options.quote.id }); return { id: 'sent' } } },
    group: { async queryGroupMetadata() { throw new Error('unexpected group lookup') } },
})
const sent = []
const auth = { fixtureClient: client, session() {}, async destroyCaches() {}, async destroy() { throw new Error('caller owns store') } }
const fakeSdk = 'data:text/javascript,' + encodeURIComponent('export { createNoopLogger } from ' + JSON.stringify(import.meta.resolve('zapo-js')) + '; export class WaClient { constructor({ store }) { return store.fixtureClient } }')
registerHooks({ resolve(specifier, context, nextResolve) {
    return nextResolve(specifier === 'zapo-js' ? fakeSdk : specifier, context)
} })
const zapoApp = new Yabai({ transport: createTransport({ auth }) }).usePrefix('!').use(ping)
await zapoApp.run()
try {
    await tick()
    client.emit('message', { key: { id: 'in', remoteJid: '1@s.whatsapp.net', remoteJidAlt: '11@lid', fromMe: false, isBroadcast: false, isNewsletter: false }, message: { conversation: '!ping' } })
    for (let i = 0; i < 100 && sent.length === 0; i++) await tick()
    assert.deepEqual(sent, [{ chatId: '1@s.whatsapp.net', type: 'text', text: 'pong', quoteId: 'in' }])
} finally { await zapoApp.stop() }
`)
    run(process.execPath, ['zapo.mjs'], consumer)
    await writeFile(join(consumer, 'zapo.ts'), `
import type { WaStore } from 'zapo-js'
import { createTransport } from '@yabaijs/zapo-adapter'
declare const auth: WaStore
export const transport = createTransport({ auth })
`)
    run(tsc, ['--module', 'nodenext', '--strict', '--target', 'es2022', '--types', 'node',
        '--skipLibCheck', '--declaration', '--emitDeclarationOnly', 'zapo.ts'], consumer)
    const adapterManifest = JSON.parse(await readFile(join(workspace, 'packages/baileys-adapter/package.json'), 'utf8'))
    const baileys = adapterManifest.peerDependencies.baileys
    run(npm, ['install', '--ignore-scripts', '--omit=optional', '--no-audit', '--no-fund',
        'file:' + native.filename, 'baileys@' + baileys], consumer)
    await writeFile(join(consumer, 'native.mjs'), `
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { registerHooks } from 'node:module'
import { setImmediate as tick } from 'node:timers/promises'

import { ping } from './ping.mjs'

const sdk = import.meta.resolve('baileys')
const fixtureSdk = 'data:text/javascript,' + encodeURIComponent('export * from ' + JSON.stringify(sdk) +
    '; export default config => Object.assign(globalThis.fixtureSocket, { logger: config.logger })')
registerHooks({ resolve(specifier, context, nextResolve) {
    if (specifier === 'baileys') return nextResolve(fixtureSdk, context)
    if (specifier.startsWith('yabai/') && specifier !== 'yabai/transport') {
        throw new Error('Unexpected Yabai subpath: ' + specifier)
    }
    return nextResolve(specifier, context)
} })
const nativeAdapter = await import('@yabaijs/baileys-adapter')
const { createTransport } = nativeAdapter
assert.equal(typeof createTransport, 'function')
assert.equal('createBaileysTransport' in nativeAdapter, false)
const { Yabai } = await import('yabai')
let sent
const socket = globalThis.fixtureSocket = {
    ev: new EventEmitter(),
    ws: new EventEmitter(),
    user: { id: '9@s.whatsapp.net' },
    end() {},
    async sendMessage(chatId, content, options) {
        sent = { chatId, ...content, quoteId: options.quoted.key.id }
        return { key: { remoteJid: chatId, fromMe: true, id: 'out' }, message: { conversation: content.text } }
    },
}
const adapter = createTransport({
    auth: { state: { creds: {}, keys: {} }, async saveCreds() {} },
    startupTimeout: 1000,
})
const app = new Yabai({ transport: adapter }).usePrefix('!').use(ping)
const started = app.run()
await tick()
socket.ev.emit('connection.update', { connection: 'open' })
await started
try {
    await socket.ev.listeners('messages.upsert')[0]({ type: 'notify', messages: [
        { key: { remoteJid: '1@s.whatsapp.net', id: 'in' }, message: { conversation: '!ping' } },
    ] })
    assert.deepEqual(sent, { chatId: '1@s.whatsapp.net', text: 'pong', quoteId: 'in' })
} finally { await app.stop() }
`)
    run(process.execPath, ['native.mjs'], consumer)
    await writeFile(join(consumer, 'native.ts'), `
import { createTransport, type TransportOptions } from '@yabaijs/baileys-adapter'
import { Yabai, type TransportAdapter } from 'yabai'
declare const options: TransportOptions
const adapter: TransportAdapter = createTransport({ auth: options.auth })
// @ts-expect-error account identity is discovered, not configured
createTransport({ auth: options.auth, identity: { id: '9@lid' } })
export const plugin = new Yabai().decorate('label', 'pong')
export const app = new Yabai({ transport: adapter }).use(plugin)
    .command('ping', c => c.action(({ label }) => label))
`)
    // Baileys RC and its Rust bridge currently ship declaration errors. Keep
    // strict checking for consumer source, as in the existing native build.
    run(tsc, ['--module', 'nodenext', '--strict', '--target', 'es2022', '--types', 'node',
        '--skipLibCheck', '--declaration', '--emitDeclarationOnly', 'native.ts'], consumer)
    console.log('Packed Baileys adapter used only public Yabai imports and emitted consumer declarations')
} finally {
    await rm(consumer, { recursive: true, force: true })
}
