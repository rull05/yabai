#!/usr/bin/env node
import { fork } from 'node:child_process'
import { readFile, writeFile, stat } from 'node:fs/promises'
import { realpathSync } from 'node:fs'
import { createRequire, isBuiltin } from 'node:module'
import { resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { performance } from 'node:perf_hooks'
import { FRAMEWORK_VERSION, MANIFEST_VERSION, printable, generateHelp, type ApplicationManifest } from './manifest.js'
import { PROJECT_TEMPLATES, scaffoldProject, type ProjectTemplate } from './scaffold.js'
import type { Yabai } from './yabai/yabai.js'

const USAGE = `Yabai ${FRAMEWORK_VERSION}\n\nUsage:\n  yabai manifest --app dist/app.js [--output manifest.json]\n  yabai inspect --app dist/app.js [--json]\n  yabai inspect --input manifest.json [--json]\n  yabai help --app dist/app.js [--scope group|private] [--include-restricted]\n  yabai doctor [--app dist/app.js] [--json]\n  yabai benchmark --app dist/app.js [--iterations 100] [--json]\n  yabai init my-bot [--template minimal|standard|modular|monorepo] [--framework <version-or-tarball>]\n\n--app executes trusted application declarations; prefer --input for static inspection.\n`
class UsageError extends Error {}
const format = (data: unknown) => JSON.stringify(data, null, 2) + '\n'
const textFlags = new Set(['app', 'input', 'output', 'scope', 'iterations', 'template', 'framework'])
const boolFlags = new Set(['json', 'include-restricted'])
function parse(args: string[]) {
    const flags = new Map<string, string | true>(), positional: string[] = []
    for (let i = 0; i < args.length; i++) {
        const arg = args[i]
        if (!arg.startsWith('--')) { positional.push(arg); continue }
        const key = arg.slice(2)
        if (flags.has(key)) throw new UsageError('Duplicate option: ' + key)
        if (boolFlags.has(key)) flags.set(key, true)
        else if (textFlags.has(key) && args[i + 1] && !args[i + 1].startsWith('--')) flags.set(key, args[++i])
        else throw new UsageError('Unknown option or missing value: ' + key)
    }
    return { flags, positional }
}
function only(flags: Map<string, string | true>, allowed: string[]) {
    for (const key of flags.keys()) if (!allowed.includes(key)) throw new UsageError('Unsupported option: ' + key)
}
async function loadApp(filename: string): Promise<Yabai<any, any>> {
    const { Yabai } = await import('./yabai/yabai.js')
    const module = await import(pathToFileURL(resolve(filename)).href)
    const source = module.createInspectionApp ?? module.default ?? module.app
    const app = await (typeof source === 'function' ? source() : source)
    if (!(app instanceof Yabai)) throw new TypeError('App module must export a Yabai instance or a factory (createInspectionApp preferred)')
    if (app.applicationPhase === 'running' || app.applicationPhase === 'starting' || app.applicationPhase === 'stopping' || app.baileys.connection) throw new Error('Inspection requires an application that is not connected or starting')
    return app
}
type Inspection = { manifest: ApplicationManifest; meanMs?: number }
// Separate application stdout (including direct fd writes and Pino) from JSON output.
// This is process isolation for output/lifetime, NOT a security sandbox for untrusted code.
async function inspectApplication(filename: string, iterations = 0): Promise<Inspection> {
    return new Promise((resolveResult, reject) => {
        const child = fork(fileURLToPath(import.meta.url), ['--internal-inspect', resolve(filename), String(iterations)], { stdio: ['ignore', 2, 2, 'ipc'], execArgv: [] })
        const timer = setTimeout(() => { child.kill(); reject(new Error('Inspection timed out')) }, 30_000)
        const done = () => clearTimeout(timer)
        child.once('error', error => { done(); reject(error) })
        child.once('exit', () => { done(); reject(new Error('Inspection process exited without a result')) })
        child.once('message', (message: unknown) => {
            done()
            const response = message as { ok?: boolean; result?: Inspection }
            if (response?.ok === true && response.result) resolveResult(response.result)
            else reject(new Error('Application inspection failed'))
            child.kill()
        })
    })
}
async function inspectionWorker(filename: string, iterations: number): Promise<void> {
    let response: { ok: boolean; result?: Inspection } = { ok: false }
    try {
        if (!Number.isSafeInteger(iterations) || iterations < 0 || iterations > 1000) throw new Error('Invalid iterations')
        const app = await loadApp(filename)
        const manifest = await app.getManifest()
        let meanMs: number | undefined
        if (iterations) {
            const start = performance.now()
            for (let i = 0; i < iterations; i++) JSON.stringify(await app.getManifest())
            meanMs = (performance.now() - start) / iterations
        }
        const result = { manifest, ...(meanMs === undefined ? {} : { meanMs }) }
        if (Buffer.byteLength(JSON.stringify(result)) > 8 * 1024 * 1024) throw new Error('Manifest exceeds CLI output limit')
        response = { ok: true, result }
    } catch { /* never forward raw exception messages */ }
    process.send?.(response, () => { process.exit(response.ok ? 0 : 1) })
}
async function staticManifest(filename: string): Promise<ApplicationManifest> {
    const path = resolve(filename)
    if ((await stat(path)).size > 8 * 1024 * 1024) throw new Error('Manifest file exceeds 8 MiB')
    const value = JSON.parse(await readFile(path, 'utf8'))
    if (!value || value.manifestVersion !== MANIFEST_VERSION || typeof value.frameworkVersion !== 'string' || !Array.isArray(value.commands) || !Array.isArray(value.plugins) || value.commands.length > 10_000 || value.plugins.length > 10_000 || !value.commands.every((c: unknown) => !!c && typeof c === 'object' && Array.isArray((c as { path?: unknown }).path) && ((c as { path: unknown[] }).path).every(x => typeof x === 'string'))) throw new TypeError('Unsupported or invalid manifest')
    return value as ApplicationManifest
}
const inspectText = (m: ApplicationManifest) => `Yabai ${printable(m.frameworkVersion)} | manifest v${m.manifestVersion}\n${m.commands.length} commands | ${m.plugins.length} plugins\n` + m.commands.map(c => '  ' + printable(c.path.join(' '))).join('\n') + '\n'
function diagnostics() {
    let baileys = false
    try { createRequire(import.meta.url).resolve('baileys'); baileys = true } catch { /* optional peer */ }
    return { frameworkVersion: FRAMEWORK_VERSION, node: process.version, recommendedNode: 24, sqlite: isBuiltin('node:sqlite'), baileysResolvable: baileys }
}
/** CLI entry point; return an exit code instead of terminating callers. */
export async function runCLI(argv: string[], io: { out(text: string): void; err(text: string): void } = { out: text => { process.stdout.write(text) }, err: text => { process.stderr.write(text) } }): Promise<number> {
    try {
        const [command, ...rest] = argv
        if (!command || command === '--help' || command === '-h') { io.out(USAGE); return 0 }
        if (command === '--version') { io.out(FRAMEWORK_VERSION + '\n'); return 0 }
        const { flags, positional } = parse(rest)
        const appFile = flags.get('app'), input = flags.get('input')
        if (command !== 'init' && positional.length) throw new UsageError('Unexpected positional arguments')
        if (command === 'init') {
            only(flags, ['template', 'framework'])
            if (positional.length !== 1) throw new UsageError('init requires a new project directory')
            const template = flags.get('template') as ProjectTemplate | undefined
            if (template && !PROJECT_TEMPLATES.includes(template)) throw new UsageError('Unknown template')
            const files = await scaffoldProject(positional[0], { template, framework: flags.get('framework') as string | undefined })
            io.out(`Created ${files.length} files. Install dependencies, build, then run inspect.\n`); return 0
        }
        if (command === 'doctor') {
            only(flags, ['app', 'json'])
            const base = diagnostics()
            const result = { ...base, ...(typeof appFile === 'string' ? { application: await inspectApplication(appFile).then(({ manifest: m }) => ({ commands: m.commands.length, plugins: m.plugins.length, executionMode: m.executionMode, contextMode: m.contextMode })) } : {}) }
            io.out(flags.has('json') ? format(result) : Object.entries(result).map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : v}`).join('\n') + '\n'); return 0
        }
        if (command === 'inspect' || command === 'manifest') {
            only(flags, command === 'inspect' ? ['app', 'input', 'json'] : ['app', 'output'])
            if ((typeof appFile === 'string') === (typeof input === 'string')) throw new UsageError('Supply exactly one of --app or --input (inspect only)')
            const m = typeof input === 'string' ? await staticManifest(input) : (await inspectApplication(appFile as string)).manifest
            const output = flags.get('output')
            const data = command === 'manifest' || flags.has('json') ? format(m) : inspectText(m)
            if (typeof output === 'string') { await writeFile(resolve(output), data, { flag: 'wx' }); io.err('Manifest written.\n') } else io.out(data)
            return 0
        }
        if (command === 'help') {
            only(flags, ['app', 'scope', 'include-restricted'])
            if (typeof appFile !== 'string') throw new UsageError('help requires --app')
            const scope = flags.get('scope')
            if (scope !== undefined && scope !== 'group' && scope !== 'private') throw new UsageError('Invalid scope')
            const result = generateHelp((await inspectApplication(appFile)).manifest, { scope, includeRestricted: flags.has('include-restricted') })
            io.out(result + '\n'); return 0
        }
        if (command === 'benchmark') {
            only(flags, ['app', 'iterations', 'json'])
            if (typeof appFile !== 'string') throw new UsageError('benchmark requires --app')
            const iterations = Number(flags.get('iterations') ?? 100)
            if (!Number.isSafeInteger(iterations) || iterations < 1 || iterations > 1000) throw new UsageError('iterations must be 1–1000')
            const { manifest, meanMs } = await inspectApplication(appFile, iterations)
            const result = { workload: 'manifest snapshot + JSON serialization (no dispatch)', commands: manifest.commands.length, iterations, meanMs: meanMs! }
            io.out(flags.has('json') ? format(result) : `${result.workload}: ${result.meanMs.toFixed(3)} ms mean (${iterations} iterations)\n`); return 0
        }
        throw new UsageError('Unknown command: ' + command)
    } catch (error) {
        // Do not print arbitrary application exceptions or stacks (they may contain secrets).
        io.err(error instanceof UsageError ? printable(error.message) + '\n' + USAGE : 'Yabai command failed. Verify the module, dependencies, input and destination; application details are not printed.\n')
        return error instanceof UsageError ? 2 : 1
    }
}
function invokedDirectly(): boolean {
    try { return !!process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url) } catch { return false }
}
if (invokedDirectly()) {
    if (process.argv[2] === '--internal-inspect' && process.send) await inspectionWorker(process.argv[3], Number(process.argv[4]))
    else process.exitCode = await runCLI(process.argv.slice(2))
}
