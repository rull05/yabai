// Emits only the portable dependency graph and checks that neither source nor
// declarations reference a native adapter or Baileys. No dependency on the TS JS API.
import assert from 'node:assert/strict'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative, sep } from 'node:path'
import { execFileSync } from 'node:child_process'
const dir = await mkdtemp(join(tmpdir(), 'yabai-core-types-'))
const tsc = process.platform === 'win32' ? 'tsc.cmd' : 'tsc'
async function* walk(root) {
    for (const item of await readdir(root, { withFileTypes: true })) {
        const path = join(root, item.name)
        if (item.isDirectory()) yield* walk(path)
        else if (item.name.endsWith('.d.ts')) yield path
    }
}
try {
    execFileSync(tsc, ['-p', 'tsconfig.core.json', '--noEmit', 'false', '--emitDeclarationOnly', '--declarationMap', 'false', '--outDir', dir], { stdio: 'inherit' })
    let count = 0
    for await (const path of walk(dir)) {
        const name = relative(dir, path).split(sep).join('/')
        assert.ok(!/^packages\/yabai\/src\/(baileys|auth)\//.test(name), `Native file in core graph: ${name}`)
        const source = await readFile(path, 'utf8')
        assert.doesNotMatch(source, /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s*|\bexport\s*\*\s*from\s*)['"](?:baileys(?:\/[^'"]*)?|[^'"]*\/baileys\/[^'"]*)['"]/, name)
        count++
    }
    assert.ok(count > 0)
    await readFile(join(dir, 'packages/yabai/src/index.d.ts'))
    console.log(`Core declaration graph: ${count} files, no Baileys dependency`)
} finally { await rm(dir, { recursive: true, force: true }) }
