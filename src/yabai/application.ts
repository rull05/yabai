import { type ManifestPlugin } from '../manifest.js'
import type { SchemaTree } from '../schema-tree.js'
import { traceSpan } from '../trace.js'
import { AsyncLocalStorage } from 'node:async_hooks'
import { Command } from '../command/command.js'
import type { AnyCommand } from '../types/index.js'
import { PluginError, resolvePlugins, observeSource } from './plugin.js'
import type { ApplicationDeclaration, ApplicationExtension, ApplicationLifecycle, PluginContext, PluginDefinition, PluginSource } from './plugin.js'

export type ApplicationPhase = 'standalone' | 'declaring' | 'preparing' | 'prepared' | 'starting' | 'running' | 'stopping' | 'failed'
type Phase = Exclude<ApplicationPhase, 'standalone'>
type Publish = (commands: readonly AnyCommand[]) => void
type Transport = { connect(): Promise<void>; disconnect(): Promise<void> }
function assertSynchronous(value: unknown): void {
    if (value && typeof (value as PromiseLike<unknown>).then === 'function') {
        void Promise.resolve(value).catch(() => {})
        throw new PluginError('INVALID_PLUGIN', 'Declaration callbacks must be synchronous; use onStart for asynchronous work')
    }
}

/** Application composition/lifetime is independent of the socket connection lifecycle. */
export class ApplicationEngine {
    #phase: Phase = 'declaring'
    #internal = new AsyncLocalStorage<{ kind: 'lifecycle' | 'dispatch'; active: boolean }>()
    #startHooks: ApplicationLifecycle[] = []
    #stopHooks: ApplicationLifecycle[] = []
    #shutdownFailed = false
    #sources: PluginSource[] = []
    #extensions: ApplicationExtension[] = []
    #commands: ApplicationDeclaration[] = []
    #prepared?: Promise<void>
    #starting?: Promise<void>
    #stopping?: Promise<void>
    #root?: AnyCommand
    #plugins: PluginDefinition[] = []
    #pluginEdges = new Map<string, string[]>()
    #entered: PluginDefinition[] = []
    #context?: PluginContext<any>
    #definition?: PluginDefinition
    #accepting = false
    #stopRequested = false
    #transportStarted = false
    #inflight = 0
    #drained?: () => void

    /** @internal */
    assertExternal(): void {
        if (this.#internal.getStore()?.active) throw new PluginError('PLUGIN_STATE', 'Application lifecycle methods cannot be awaited inside their own lifecycle or dispatch callbacks')
    }
    private async inside<T>(kind: 'lifecycle' | 'dispatch', fn: () => Promise<T>): Promise<T> {
        const marker = { kind, active: true }
        try { return await this.#internal.run(marker, fn) } finally { marker.active = false }
    }
    get phase(): Phase { return this.#phase }
    private assertDeclaring(): void {
        if (this.#phase !== 'declaring' || this.#definition) throw new PluginError('PLUGIN_STATE', 'Application declarations are sealed after prepare or plugin composition begins')
    }
    /** Capture declarations, never a live command tree or transport. */
    getPluginDefinition(name: string): PluginDefinition {
        return this.#definition ??= Object.freeze({
            name,
            dependencies: Object.freeze([...this.#sources]),
            extensions: Object.freeze([...this.#extensions]),
            commands: Object.freeze([...this.#commands]),
            start: Object.freeze([...this.#startHooks]),
            stop: Object.freeze([...this.#stopHooks]),
        })
    }
    use(source: PluginSource): void { this.assertDeclaring(); this.#sources.push(observeSource(source)) }
    extend(fn: ApplicationExtension): void { this.assertDeclaring(); this.#extensions.push(fn) }
    command(declaration: ApplicationDeclaration): void { this.assertDeclaring(); this.#commands.push(declaration) }
    onStart(fn: ApplicationLifecycle): void {
        this.assertDeclaring()
        if (typeof fn !== 'function') throw new PluginError('INVALID_PLUGIN', 'Application start hook must be a function')
        this.#startHooks.push(fn)
    }
    onStop(fn: ApplicationLifecycle): void {
        this.assertDeclaring()
        if (typeof fn !== 'function') throw new PluginError('INVALID_PLUGIN', 'Application stop hook must be a function')
        this.#stopHooks.push(fn)
    }

    get context(): PluginContext<any> {
        if (!this.#context) throw new PluginError('PLUGIN_STATE', 'Call await app.prepare() or app.run() before accessing application context')
        return this.#context
    }
    get pluginNames(): readonly string[] { return Object.freeze(this.#plugins.map(plugin => plugin.name)) }

    getManifestPlugins(): readonly ManifestPlugin[] {
        return Object.freeze(this.#plugins.map(plugin => Object.freeze({
            name: plugin.name,
            dependencies: Object.freeze([...new Set(this.#pluginEdges.get(plugin.name) ?? [])]),
            commands: Object.freeze(plugin.commands.map(command => command.name)),
            startHooks: plugin.start.length, stopHooks: plugin.stop.length,
        })))
    }
    getManifestRoot(): { models: readonly Readonly<{ name: string; schema: SchemaTree }>[]; macros: readonly string[] } {
        return { models: this.#root?.getManifestModels() ?? [], macros: this.#root?.getMacroNames() ?? [] }
    }

    prepare(publish: Publish): Promise<void> {
        this.assertExternal()
        if (this.#prepared) return this.#prepared
        this.#phase = 'preparing'
        this.#prepared = Promise.resolve().then(() => this.inside('lifecycle', async () => {
            const edges = new Map<string, string[]>()
            const plugins = await traceSpan('pluginResolve', () => resolvePlugins(this.#sources, edges))
            const root = new Command().as('global')
            const extension = (fn: ApplicationExtension) => {
                const result = fn(root as AnyCommand)
                assertSynchronous(result)
                if (result !== root) throw new PluginError('INVALID_PLUGIN', 'Extension must synchronously return its supplied builder')
                root.assertApplicationExtension()
            }
            for (const plugin of plugins) for (const fn of plugin.extensions) extension(fn)
            for (const fn of this.#extensions) extension(fn)
            const commands: AnyCommand[] = []
            for (const declaration of [...plugins.flatMap(plugin => plugin.commands), ...this.#commands]) {
                const { name, group, configure } = declaration
                const child = root.mountApplication(seed => {
                    const named = seed.name(name)
                    const result = configure((group ? named.as('global') : named) as AnyCommand)
                    assertSynchronous(result)
                    if (result !== named || result.meta.name !== name) throw new PluginError('INVALID_PLUGIN', 'Command callback must return its supplied builder with its original name')
                    if (group && !Object.keys(result.getSubcommands()).length) throw new PluginError('INVALID_PLUGIN', 'Application group must have at least one child')
                    return result
                })
                commands.push(child)
            }
            root.getSubcommands() // materialize the ownership index before first dispatch
            const context = Object.freeze({ ...root.decorator, store: root.store })
            // Publish only after all dependency resolution and declaration validation succeed.
            publish(commands)
            this.#plugins = plugins
            this.#pluginEdges = edges
            this.#root = root as AnyCommand
            this.#context = context
            this.#phase = 'prepared'
        })).catch(error => {
            this.#phase = 'failed'
            throw error instanceof PluginError ? error : new PluginError('INVALID_PLUGIN', `Application composition failed: ${error instanceof Error ? error.message : String(error)}`, { cause: error })
        })
        return this.#prepared
    }

    /** Managed commands must belong to the published tree, including redirect targets. */
    owns(command: AnyCommand, topLevel = false): boolean {
        if (!this.#root || command === this.#root) return false
        if (topLevel) return command.getParent() === this.#root && this.#root.getSubcommands()[command.meta.name] === command
        const visited = new Set<AnyCommand>()
        let current = command
        for (;;) {
            if (visited.has(current)) return false
            visited.add(current)
            const parent = current.getParent()
            if (!parent || parent.getSubcommands()[current.meta.name] !== current) return false
            if (parent === this.#root) return true
            current = parent
        }
    }

    allowsExecution(command: AnyCommand): boolean {
        const marker = this.#internal.getStore()
        return marker?.kind === 'dispatch' && marker.active && this.owns(command)
    }
    async dispatch<T>(fn: () => Promise<T>, skipped: T): Promise<T> {
        const done = this.enterDispatch()
        if (!done) return skipped
        try { return await this.inside('dispatch', fn) } finally { done() }
    }
    private enterDispatch(): (() => void) | undefined {
        if (!this.#accepting) return
        this.#inflight++
        let done = false
        return () => {
            if (done) return
            done = true
            if (--this.#inflight === 0) { const drained = this.#drained; this.#drained = undefined; drained?.() }
        }
    }
    private async drain(): Promise<void> {
        if (this.#inflight) await new Promise<void>(resolve => { this.#drained = resolve })
    }

    run(publish: Publish, transport: Transport): Promise<void> {
        this.assertExternal()
        if (this.#shutdownFailed) return Promise.reject(new PluginError('PLUGIN_STATE', 'Application cannot restart after failed cleanup'))
        if (this.#stopping) return Promise.reject(new PluginError('PLUGIN_STATE', 'Application is stopping'))
        if (this.#starting) return this.#starting
        if (this.#phase === 'running') return Promise.resolve()
        this.#stopRequested = false
        const prepared = this.prepare(publish)
        const task = Promise.resolve().then(async () => {
            await prepared
            await this.inside('lifecycle', async () => {
                this.#phase = 'starting'
                try {
                    const applicationHooks: PluginDefinition = {
                        name: '(application)', dependencies: [], extensions: [], commands: [],
                        start: this.#startHooks, stop: this.#stopHooks,
                    }
                    for (const plugin of [...this.#plugins, applicationHooks]) {
                        if (this.#stopRequested) throw new PluginError('PLUGIN_STATE', 'Application startup cancelled')
                        // Mark entered before invoking hooks so partially started plugins are rolled back.
                        this.#entered.push(plugin)
                        if (plugin.start.length) await traceSpan('pluginStart', async () => {
                            for (const hook of plugin.start) {
                                if (this.#stopRequested) throw new PluginError('PLUGIN_STATE', 'Application startup cancelled')
                                await hook(this.context)
                            }
                        }, plugin.name)
                    }
                    if (this.#stopRequested) throw new PluginError('PLUGIN_STATE', 'Application startup cancelled')
                    this.#transportStarted = true
                    this.#accepting = true
                    await traceSpan('transportConnect', () => transport.connect())
                    if (!this.#stopRequested) this.#phase = 'running'
                } catch (cause) {
                    const errors = await this.cleanup(transport.disconnect)
                    this.#shutdownFailed = errors.length > 0
                    this.#phase = this.#shutdownFailed ? 'failed' : 'prepared'
                    throw new PluginError('PLUGIN_START', 'Application startup failed', {
                        cause: errors.length ? new AggregateError([cause, ...errors], 'Startup and rollback failed') : cause,
                    })
                }
            })
        })
        this.#starting = task.finally(() => { this.#starting = undefined })
        return this.#starting
    }

    stop(disconnect: () => Promise<void>): Promise<void> {
        this.assertExternal()
        if (this.#stopping) return this.#stopping
        this.#stopRequested = true
        this.#accepting = false
        const starting = this.#starting
        const task = Promise.resolve().then(async () => {
            if (starting) { try { await starting } catch { /* run() reports startup/rollback failures */ } }
            if (!this.#entered.length && !this.#transportStarted) return
            this.#phase = 'stopping'
            const errors = await this.inside('lifecycle', () => this.cleanup(disconnect))
            this.#shutdownFailed = errors.length > 0
            this.#phase = this.#shutdownFailed ? 'failed' : 'prepared'
            if (errors.length) throw new PluginError('PLUGIN_STOP', 'Application shutdown failed', { cause: new AggregateError(errors) })
        })
        this.#stopping = task.finally(() => { this.#stopping = undefined })
        return this.#stopping
    }

    private async cleanup(disconnect: () => Promise<void>): Promise<unknown[]> {
        this.#accepting = false
        const errors: unknown[] = []
        // Stop new dispatches; keep plugin resources alive until admitted handlers settle.
        await this.drain()
        if (this.#transportStarted) {
            this.#transportStarted = false
            try { await traceSpan('transportDisconnect', disconnect) } catch (error) { errors.push(error) }
        }
        for (const plugin of this.#entered.splice(0).reverse()) {
            for (const hook of [...plugin.stop].reverse()) {
                try { await traceSpan('pluginStop', async () => { await hook(this.context) }, plugin.name) } catch (error) { errors.push(error) }
            }
        }
        return errors
    }
}
