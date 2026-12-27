import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const read = path => JSON.parse(readFileSync(new URL('../' + path, import.meta.url), 'utf8'))
const root = read('package.json')
const lock = read('package-lock.json')
const core = read('packages/yabai/package.json')
const native = read('packages/baileys-adapter/package.json')
const workspaces = ['packages/yabai', 'packages/memory-adapter', 'packages/baileys-adapter', 'packages/adapter-testkit', 'packages/create-yabai', 'packages/zapo-adapter']

test('workspace root is private and each public package has a locked local link', () => {
    assert.equal(root.private, true)
    assert.deepEqual(root.workspaces, workspaces)
    assert.equal(lock.lockfileVersion, 3)
    assert.deepEqual(lock.packages[''].workspaces, workspaces)
    for (const path of workspaces) {
        const pkg = read(path + '/package.json')
        assert.notEqual(pkg.private, true)
        assert.equal(lock.packages[path].version, pkg.version)
        assert.deepEqual(lock.packages['node_modules/' + pkg.name], { resolved: path, link: true })
        for (const field of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
            assert.deepEqual(lock.packages[path][field] ?? {}, pkg[field] ?? {}, `${pkg.name}: ${field}`)
            for (const version of Object.values(pkg[field] ?? {})) assert.doesNotMatch(version, /^(?:file:|workspace:)/)
        }
        if (pkg.peerDependencies?.yabai) assert.equal(pkg.peerDependencies.yabai, core.version)
    }
})

test('native libraries are owned exclusively by adapters', () => {
    for (const path of ['package.json', ...workspaces.filter(path => !['packages/baileys-adapter', 'packages/zapo-adapter'].includes(path)).map(path => path + '/package.json')]) {
        const pkg = read(path)
        for (const field of ['dependencies', 'optionalDependencies', 'peerDependencies', 'devDependencies']) {
            for (const name of Object.keys(pkg[field] ?? {})) {
                assert.doesNotMatch(name, /^(?:baileys(?:-core)?|zapo-js|@yabaijs\/(?:baileys|zapo)-adapter)$/)
            }
        }
    }
    assert.equal(native.peerDependencies.baileys, '7.3.0')
    assert.equal(read('packages/zapo-adapter/package.json').peerDependencies['zapo-js'], '1.14.0')
    assert.equal(core.name, 'yabai')
})

function* sources(dir) {
    for (const item of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, item.name)
        if (item.isDirectory()) yield* sources(path)
        else if (item.name.endsWith('.ts') || item.name.endsWith('.mjs')) yield path
    }
}

test('core and adapter source boundaries do not use cross-package private paths', () => {
    for (const dir of ['packages/yabai/src', 'packages/baileys-adapter/src', 'packages/memory-adapter/src', 'packages/zapo-adapter/src']) {
        for (const path of sources(dir)) {
            const source = readFileSync(path, 'utf8')
            // Workspace resolution must use package exports, never paths into another workspace.
            assert.doesNotMatch(source, /['"][^'"\n]*\.\.\/(?:yabai|baileys-adapter|memory-adapter)\/(?:src|dist)\//, path)
            assert.doesNotMatch(source, /['"]yabai\/(?!transport['"])[^'"\n]+['"]/, path)
            if (dir === 'packages/yabai/src') assert.doesNotMatch(source, /(?:from\s*|import\s*\(\s*|import\s*)['"](?:baileys(?:-core)?|zapo-js|@yabaijs\/[^'"]+)(?:\/[^'"]*)?['"]/, path)
        }
    }
})
