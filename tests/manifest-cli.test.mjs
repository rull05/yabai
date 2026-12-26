import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, writeFile, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { scaffoldProject, PROJECT_TEMPLATES } from 'yabai'
const cli = fileURLToPath(new URL('../packages/yabai/dist/cli.js', import.meta.url))
const run = (...args) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', timeout: 15000 })
const temp = async t => { const dir = await mkdtemp(join(tmpdir(), 'yabai-manifest-')); t.after(() => rm(dir, { recursive: true, force: true })); return dir }

test('CLI inspects trusted modules without connecting, separates stdout/stderr, writes non-overwriting manifests and reads static JSON', async t => {
    const dir = await temp(t), file = join(dir, 'app.mjs'), output = join(dir, 'manifest.json')
    await writeFile(file, `import { Yabai } from ${JSON.stringify(new URL('../packages/yabai/dist/index.js', import.meta.url).href)}\nconsole.log('declaration log')\nimport { writeSync } from 'node:fs'\nwriteSync(1, 'direct fd log\\n')\nexport const createInspectionApp = () => new Yabai({ transport: {name:'inspection',identity:{id:'1@lid'},async start(){throw new Error('must not connect')},async stop(){},async sendText(){throw new Error('must not send')}} }).usePrefix('!').command('ping', seed => seed.action('pong')).onApplicationStart(() => { throw new Error('must not start') })`)
    let result = run('manifest', '--app', file)
    assert.equal(result.status, 0, result.stderr); assert.equal(JSON.parse(result.stdout).commands[0].name, 'ping'); assert.match(result.stderr, /declaration log/); assert.match(result.stderr, /direct fd log/)
    result = run('manifest', '--app', file, '--output', output)
    assert.equal(result.status, 0, result.stderr); assert.equal(result.stdout, ''); assert.equal(JSON.parse(await readFile(output, 'utf8')).manifestVersion, 1)
    assert.equal(run('manifest', '--app', file, '--output', output).status, 1)
    await rm(file)
    assert.match(run('inspect', '--input', output).stdout, /ping/)
    assert.equal(JSON.parse(run('inspect', '--input', output, '--json').stdout).commands.length, 1)
    await writeFile(output, '{"manifestVersion":2}'); assert.equal(run('inspect', '--input', output).status, 1)
})

test('CLI usage, doctor, benchmark and failure output have explicit exit codes', async t => {
    const dir = await temp(t), file = join(dir, 'app.mjs')
    assert.equal(run('--version').stdout.trim(), '2.0.0-alpha.3.1'); assert.equal(run('manifest').status, 2); assert.equal(run('nope').status, 2)
    assert.equal(typeof JSON.parse(run('doctor', '--json').stdout).sqlite, 'boolean')
    await writeFile(file, `import { Yabai } from ${JSON.stringify(new URL('../packages/yabai/dist/index.js', import.meta.url).href)}; export default () => new Yabai({transport:{name:'inspection',identity:{id:'1@lid'},async start(){},async stop(){},async sendText(){throw new Error('must not send')}}}).command('ping', c=>c.action('pong'))`)
    const bench = run('benchmark', '--app', file, '--iterations', '3', '--json')
    assert.equal(bench.status, 0, bench.stderr); assert.equal(JSON.parse(bench.stdout).iterations, 3)
    assert.equal(run('benchmark', '--app', file, '--iterations', '0').status, 2)
    assert.match(run('help', '--app', file).stdout, /ping/)
    await writeFile(file, `throw new Error('DO_NOT_PRINT_SECRET')`)
    const failure = run('manifest', '--app', file); assert.equal(failure.status, 1); assert.doesNotMatch(failure.stderr, /DO_NOT_PRINT_SECRET/)
})

test('all four scaffold layouts are generated without auth files, install or overwrite', async t => {
    const dir = await temp(t)
    for (const template of PROJECT_TEMPLATES) {
        const root = join(dir, template), files = await scaffoldProject(root, { template, framework: 'file:/tmp/yabai.tgz' })
        assert.ok(Object.isFrozen(files)); assert.ok(files.includes('README.md'))
        const bot = template === 'monorepo' ? join(root, 'apps/bot') : root
        const pkg = JSON.parse(await readFile(join(bot, 'package.json'), 'utf8'))
        assert.equal(pkg.dependencies.yabai, 'file:/tmp/yabai.tgz'); assert.equal(pkg.scripts.inspect, 'yabai inspect --app dist/app.js')
        assert.match(await readFile(join(bot, 'src/app.ts'), 'utf8'), /createInspectionApp/)
        assert.match(await readFile(join(bot, 'src/index.ts'), 'utf8'), /createInspectionApp/)
        assert.match(await readFile(join(root, '.gitignore'), 'utf8'), /auth_info\//)
        await assert.rejects(stat(join(root, 'node_modules')), { code: 'ENOENT' }); await assert.rejects(stat(join(bot, 'auth_info')), { code: 'ENOENT' })
        await assert.rejects(scaffoldProject(root), { code: 'EEXIST' })
        if (template === 'monorepo') assert.equal(JSON.parse(await readFile(join(root, 'package.json'), 'utf8')).workspaces.length, 2)
    }
    assert.equal(run('init', join(dir, 'cli-project'), '--template', 'standard').status, 0)
    assert.equal(run('init', join(dir, 'bad-template'), '--template', 'unknown').status, 2)
})


test('CLI inspects a transport-free Yabai plugin without starting it', async t => {
    const dir = await temp(t), file = join(dir, 'plugin.mjs')
    await writeFile(file, `import { Yabai } from ${JSON.stringify(new URL('../packages/yabai/dist/index.js', import.meta.url).href)}; export default new Yabai().command('ping', c => c.action('pong')).onApplicationStart(() => { throw new Error('must not start') })`)
    const result = run('manifest', '--app', file)
    assert.equal(result.status, 0, result.stderr)
    const manifest = JSON.parse(result.stdout)
    assert.equal(manifest.commands[0].name, 'ping')
    assert.equal('transport' in manifest, false)
})
