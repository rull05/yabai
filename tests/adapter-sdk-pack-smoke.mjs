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
    const core = pack('.')
    const memory = pack('./packages/adapter-memory')
    const native = pack('./packages/adapter-baileys')
    assert.ok(memory.files.some(file => file.path === 'dist/index.d.ts'))
    assert.ok(memory.files.some(file => file.path === 'LICENSE'))
    assert.ok(memory.files.every(file => !file.path.startsWith('src/')))
    assert.ok(native.files.some(file => file.path === 'dist/baileys/normalized.d.ts'))
    assert.ok(native.files.some(file => file.path === 'LICENSE'))
    assert.ok(native.files.every(file => !/^dist\/(conversation|command|transport|yabai|baileys\/adapter)/.test(file.path)))
    const manifest = JSON.parse(await readFile(join(workspace, 'package.json'), 'utf8'))
    await writeFile(join(consumer, 'package.json'), JSON.stringify({
        private: true, type: 'module',
        dependencies: {
            yabai: 'file:' + core.filename,
            [memory.name]: 'file:' + memory.filename,
            '@types/node': manifest.devDependencies['@types/node'],
        },
    }))
    run(npm, ['install', '--ignore-scripts', '--omit=optional', '--no-audit', '--no-fund'], consumer)
    await writeFile(join(consumer, 'smoke.mjs'), `
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { MemoryAdapter } from '@yabai-js/adapter-memory'
import { Command, Yabai } from 'yabai/core'
const require = createRequire(import.meta.url)
for (const dependency of ['baileys', 'fluent-ffmpeg']) {
    assert.throws(() => require.resolve(dependency), { code: 'MODULE_NOT_FOUND' })
}
const adapter = new MemoryAdapter({ identity: { id: '9@lid' } })
const app = new Yabai({ transport: adapter }).usePrefix('!').register(new Command().name('ping').action('pong'))
await app.run()
try {
    await adapter.receive({ id: 'in', sender: { id: '1@lid' }, chatId: '1@lid', text: '!ping' })
    assert.equal(adapter.drainOutbox()[0].text, 'pong')
} finally { await app.stop() }
`)
    run(process.execPath, ['smoke.mjs'], consumer)
    await writeFile(join(consumer, 'smoke.ts'), `
import { MemoryAdapter } from '@yabai-js/adapter-memory'
import { Yabai, type TransportAdapter } from 'yabai/core'
const adapter: TransportAdapter = new MemoryAdapter({ identity: { id: '9@lid' } })
export const app = new Yabai({ transport: adapter })
`)
    run(tsc, ['--module', 'nodenext', '--strict', '--target', 'es2022', '--types', 'node', '--declaration', '--emitDeclarationOnly', 'smoke.ts'], consumer)
    console.log('Packed memory adapter and core ran and emitted consumer types without Baileys or fluent-ffmpeg')
    const lockfile = JSON.parse(await readFile(join(workspace, 'package-lock.json'), 'utf8'))
    const baileys = lockfile.packages['node_modules/baileys'].version
    run(npm, ['install', '--ignore-scripts', '--omit=optional', '--no-audit', '--no-fund',
        'file:' + native.filename, 'baileys@' + baileys], consumer)
    await writeFile(join(consumer, 'native.mjs'), `
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { registerHooks } from 'node:module'
import { setImmediate as tick } from 'node:timers/promises'

registerHooks({ resolve(specifier, context, nextResolve) {
    if (specifier === 'yabai' || (specifier.startsWith('yabai/') &&
        specifier !== 'yabai/core' && specifier !== 'yabai/transport')) {
        throw new Error('Unexpected dependency on the legacy Yabai entry or internals')
    }
    return nextResolve(specifier, context)
} })
const { createBaileysTransport } = await import('@yabai-js/adapter-baileys')
const { Command, Yabai } = await import('yabai/core')
let sent
const socket = {
    ev: new EventEmitter(),
    ws: new EventEmitter(),
    user: { id: '9@s.whatsapp.net' },
    end() {},
    async sendMessage(chatId, content, options) {
        sent = { chatId, ...content, quoteId: options.quoted.key.id }
        return { key: { remoteJid: chatId, fromMe: true, id: 'out' }, message: { conversation: content.text } }
    },
}
const adapter = createBaileysTransport({
    identity: { id: '9@s.whatsapp.net' },
    auth: { state: { creds: {}, keys: {} }, async saveCreds() {} },
    startupTimeout: 1000,
}, config => Object.assign(socket, { logger: config.logger }))
const app = new Yabai({ transport: adapter }).usePrefix('!').register(new Command().name('ping').action('pong'))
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
import { createBaileysTransport, type BaileysTransportOptions } from '@yabai-js/adapter-baileys'
import { Yabai, type TransportAdapter } from 'yabai/core'
declare const options: BaileysTransportOptions
const adapter: TransportAdapter = createBaileysTransport(options)
export const app = new Yabai({ transport: adapter })
`)
    // Baileys RC and its Rust bridge currently ship declaration errors. Keep
    // strict checking for consumer source, as in the existing native build.
    run(tsc, ['--module', 'nodenext', '--strict', '--target', 'es2022', '--types', 'node',
        '--skipLibCheck', '--declaration', '--emitDeclarationOnly', 'native.ts'], consumer)
    console.log('Packed Baileys adapter used only public Yabai imports and emitted consumer declarations')
} finally {
    await rm(consumer, { recursive: true, force: true })
}
