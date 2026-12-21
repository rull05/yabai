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
    assert.ok(memory.files.some(file => file.path === 'dist/index.d.ts'))
    assert.ok(memory.files.some(file => file.path === 'LICENSE'))
    assert.ok(memory.files.every(file => !file.path.startsWith('src/')))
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
} finally {
    await rm(consumer, { recursive: true, force: true })
}
