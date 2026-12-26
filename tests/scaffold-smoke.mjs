// Full integration release gate: needs registry access, real dependencies and a built package.
import assert from 'node:assert/strict'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { PROJECT_TEMPLATES, scaffoldProject } from '../packages/yabai/dist/scaffold.js'
const dir = await mkdtemp(join(tmpdir(), 'yabai-scaffold-smoke-'))
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm'
const run = (args, cwd = process.cwd()) => execFileSync(npm, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], timeout: 180_000 })
try {
    const packed = JSON.parse(run(['pack', './packages/yabai', '--ignore-scripts', '--json', '--pack-destination', dir]))[0]
    const framework = 'file:' + join(dir, packed.filename)
    for (const template of PROJECT_TEMPLATES) {
        const root = join(dir, template)
        await scaffoldProject(root, { template, framework })
        run(['install', '--ignore-scripts', '--no-audit', '--no-fund'], root)
        run(['run', 'build'], root)
        assert.match(run(['run', 'inspect'], root), /ping/)
        const bot = template === 'monorepo' ? join(root, 'apps/bot') : root
        await assert.rejects(stat(join(bot, 'auth_info')), { code: 'ENOENT' })
        console.log(`${template}: installed, built, inspected without credentials`)
    }
} finally { await rm(dir, { recursive: true, force: true }) }
