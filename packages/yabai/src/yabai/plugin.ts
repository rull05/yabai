import { modelEntries } from '../command/models.js'
import type { Command } from '../command/command.js'
import type { MacroRegistry } from '../command/macro.js'
import type { ApplicationGlobal } from '../command/scope.js'
import type { AnyCommand, ContextKeys, EmptySingleton, MaybePromise, ModelRegistry, NewFieldName, ReservedContextKey, SingletonBase } from '../types/index.js'

export type ApplicationBuilder<S extends SingletonBase = EmptySingleton, M extends MacroRegistry = {}> =
    Command<'all', Command['~Metadata'], S, 'global', undefined, M>
export type ApplicationCommand<S extends SingletonBase = EmptySingleton, M extends MacroRegistry = {}> =
    Command<'all', Command['~Metadata'], S, 'local', ApplicationGlobal<S, M>, M>
export type NamedApplicationCommand<N extends string, S extends SingletonBase, M extends MacroRegistry, V extends 'local' | 'global' = 'local'> =
    Command<'all', Omit<Command['~Metadata'], 'name' | 'pattern'> & { name: N; pattern: `${N}` }, S, V, ApplicationGlobal<S, M>, M>
/** Avoid multiplying identical intersection trees for diamond dependencies. */
type MergeFields<A, B> = [A] extends [B] ? A : [B] extends [A] ? B : { [K in keyof (A & B)]: (A & B)[K] }
export type MergeSingleton<A extends SingletonBase, B extends SingletonBase> = {
    [K in keyof EmptySingleton]: MergeFields<A[K], B[K]>
}
export type MergeMacros<A extends MacroRegistry, B extends MacroRegistry> = MergeFields<A, B>
// Equal types may represent the same shared dependency. Object identity and
// duplicate declarations are checked by the runtime graph, not guessed here.
type IncompatibleKeys<A, B> = { [K in keyof A & keyof B]:
    [A[K]] extends [B[K]] ? [B[K]] extends [A[K]] ? never : K : K
}[keyof A & keyof B]
type IncompatibleFields<A extends SingletonBase, B extends SingletonBase> = {
    [K in keyof EmptySingleton]: IncompatibleKeys<A[K], B[K]>
}[keyof EmptySingleton]
type CrossContextFields<A extends SingletonBase, B extends SingletonBase> =
    Extract<keyof A['decorator'], keyof B['derive'] | keyof B['resolve']> |
    Extract<keyof A['derive'], keyof B['decorator'] | keyof B['resolve']> |
    Extract<keyof A['resolve'], keyof B['decorator'] | keyof B['derive']>
export type PluginCompositionCheck<A extends SingletonBase, B extends SingletonBase, M extends MacroRegistry, N extends MacroRegistry> =
    [IncompatibleFields<A, B> | CrossContextFields<A, B> | IncompatibleKeys<M, N>] extends [never] ? [] : [never]

export type Decorated<S extends SingletonBase, K extends string, V> = Omit<S, 'decorator'> & { decorator: S['decorator'] & Record<K, V> }
export type Modeled<S extends SingletonBase, D extends ModelRegistry> = Omit<S, 'models'> & { models: S['models'] & D }
export type Stored<S extends SingletonBase, K extends string, V> = Omit<S, 'store'> & { store: S['store'] & Record<K, V> }
export type PluginContext<S extends SingletonBase> = Readonly<S['decorator']> & { readonly store: S['store'] }
/** Internal protocol shared by immutable plugins and transport-free Yabai builders. */
export const pluginDefinition = Symbol('yabai.pluginDefinition')
export interface PluginDeclaration<S extends SingletonBase, M extends MacroRegistry> {
    readonly '~Singleton': S
    readonly '~Macros': M
    [pluginDefinition](): PluginDefinition
}
export type AnyPlugin = PluginDeclaration<any, any>
export type PluginModule<P extends AnyPlugin> = { default: P }
export type PluginSource<P extends AnyPlugin = AnyPlugin> = P | PluginModule<P> |
    PromiseLike<P | PluginModule<P>> | (() => MaybePromise<P | PluginModule<P>>)
export type PluginSingleton<P extends AnyPlugin> = P['~Singleton']
export type PluginMacros<P extends AnyPlugin> = P['~Macros']
export type PluginErrorCode = 'INVALID_PLUGIN' | 'PLUGIN_CONFLICT' | 'PLUGIN_CYCLE' | 'PLUGIN_STATE' | 'PLUGIN_START' | 'PLUGIN_STOP'
export class PluginError extends Error {
    constructor(public readonly code: PluginErrorCode, message: string, options?: ErrorOptions) {
        super(message, options)
        this.name = 'PluginError'
    }
}

export type CommandDeclarationResult = Pick<AnyCommand, '~Scope' | '~Metadata' | '~Singleton'>
export type ApplicationExtensionResult = Command<'all', any, any, 'global', undefined, any>
export type ApplicationExtension = (seed: AnyCommand) => AnyCommand
export interface ApplicationDeclaration {
    readonly name: string
    readonly group: boolean
    readonly configure: ApplicationExtension
}
export function commandDeclaration(name: string, group: boolean, configure: ApplicationExtension): ApplicationDeclaration {
    if (typeof name !== 'string' || !name || /\s/.test(name) || typeof configure !== 'function') {
        throw new PluginError('INVALID_PLUGIN', 'Application command requires a single nonempty name and builder callback')
    }
    return Object.freeze({ name, group, configure })
}
export type ApplicationLifecycle = (ctx: PluginContext<any>) => MaybePromise<void>
export interface PluginDefinition {
    readonly name: string
    readonly dependencies: readonly PluginSource[]
    readonly extensions: readonly ApplicationExtension[]
    readonly commands: readonly ApplicationDeclaration[]
    readonly start: readonly ApplicationLifecycle[]
    readonly stop: readonly ApplicationLifecycle[]
}

// Attach a rejection observer immediately to already-started imports, but keep
// the original rejection for prepare(). Lazy factories are not invoked here.
export function observeSource<P extends AnyPlugin>(source: PluginSource<P>): PluginSource<P> {
    if (source && typeof (source as PromiseLike<unknown>).then === 'function') {
        const promise = Promise.resolve(source as PromiseLike<P | PluginModule<P>>)
        void promise.catch(() => {})
        return promise
    }
    return source
}

/** Immutable, reusable plugin declaration. No network or lifecycle work occurs here. */
export class YabaiPlugin<S extends SingletonBase = EmptySingleton, M extends MacroRegistry = {}> {
    declare readonly '~Singleton': S
    declare readonly '~Macros': M
    #definition: PluginDefinition

    constructor(config: { name: string }) {
        if (typeof config.name !== 'string' || !config.name.trim() || config.name !== config.name.trim()) {
            throw new PluginError('INVALID_PLUGIN', 'Plugin name must be a nonempty trimmed string')
        }
        this.#definition = Object.freeze({
            name: config.name, dependencies: Object.freeze([]), extensions: Object.freeze([]),
            commands: Object.freeze([]), start: Object.freeze([]), stop: Object.freeze([]),
        })
    }

    get name(): string { return this.#definition.name }
    /** @internal Immutable snapshot consumed by the application graph. */
    getDefinition(): PluginDefinition { return this.#definition }
    /** @internal */
    [pluginDefinition](): PluginDefinition { return this.#definition }

    private copy<T extends SingletonBase, R extends MacroRegistry>(changes: Partial<PluginDefinition>): YabaiPlugin<T, R> {
        const next = new YabaiPlugin<T, R>({ name: this.name })
        next.#definition = Object.freeze({ ...this.#definition, ...changes })
        return next
    }

    use<P extends AnyPlugin>(source: PluginSource<P>, ..._check: PluginCompositionCheck<S, PluginSingleton<P>, M, PluginMacros<P>>): YabaiPlugin<MergeSingleton<S, PluginSingleton<P>>, MergeMacros<M, PluginMacros<P>>> {
        return this.copy({ dependencies: Object.freeze([...this.#definition.dependencies, observeSource(source)]) })
    }

    extend<C extends ApplicationExtensionResult>(configure: (seed: ApplicationBuilder<S, M>) => C): YabaiPlugin<C['~Singleton'], C['~Macros']> {
        if (typeof configure !== 'function') throw new PluginError('INVALID_PLUGIN', 'Plugin extension must be a function')
        return this.copy({ extensions: Object.freeze([...this.#definition.extensions, configure as unknown as ApplicationExtension]) })
    }

    decorate<const K extends string, V>(key: NewFieldName<K, ReservedContextKey | ContextKeys<S>>, value: V): YabaiPlugin<Decorated<S, K, V>, M> {
        return this.copy({ extensions: Object.freeze([...this.#definition.extensions, (seed: AnyCommand) => seed.decorate(key as never, value)]) })
    }

    state<const K extends string, V>(key: NewFieldName<K, keyof S['store'] | keyof Object | 'prototype'>, value: V): YabaiPlugin<Stored<S, K, V>, M> {
        return this.copy({ extensions: Object.freeze([...this.#definition.extensions, (seed: AnyCommand) => seed.state(key as never, value)]) })
    }

    model<const D extends ModelRegistry>(definitions: D & Record<Extract<keyof D, keyof S['models']>, never>): YabaiPlugin<Modeled<S, D>, M> {
        const snapshot = Object.freeze(Object.fromEntries(modelEntries(definitions)))
        return this.copy({ extensions: Object.freeze([...this.#definition.extensions, (seed: AnyCommand) => seed.model(snapshot as never)]) })
    }

    command<const N extends string>(name: N, configure: (seed: NamedApplicationCommand<N, S, M>) => CommandDeclarationResult): YabaiPlugin<S, M> {
        return this.copy({ commands: Object.freeze([...this.#definition.commands, commandDeclaration(name, false, configure as unknown as ApplicationExtension)]) })
    }

    group<const N extends string>(name: N, configure: (seed: NamedApplicationCommand<N, S, M, 'global'>) => CommandDeclarationResult): YabaiPlugin<S, M> {
        return this.copy({ commands: Object.freeze([...this.#definition.commands, commandDeclaration(name, true, configure as unknown as ApplicationExtension)]) })
    }

    onStart(callback: (ctx: PluginContext<S>) => MaybePromise<void>): YabaiPlugin<S, M> {
        if (typeof callback !== 'function') throw new PluginError('INVALID_PLUGIN', 'Plugin start hook must be a function')
        return this.copy({ start: Object.freeze([...this.#definition.start, callback as ApplicationLifecycle]) })
    }

    onStop(callback: (ctx: PluginContext<S>) => MaybePromise<void>): YabaiPlugin<S, M> {
        if (typeof callback !== 'function') throw new PluginError('INVALID_PLUGIN', 'Plugin stop hook must be a function')
        return this.copy({ stop: Object.freeze([...this.#definition.stop, callback as ApplicationLifecycle]) })
    }
}

/** Resolve dependencies once per prepare, in deterministic dependency-first order. */
export async function resolvePlugins(sources: readonly PluginSource[], edges?: Map<string, string[]>): Promise<PluginDefinition[]> {
    const resolved = new Map<PluginSource, Promise<AnyPlugin>>()
    const names = new Map<string, AnyPlugin>()
    const active = new Set<AnyPlugin>()
    const done = new Set<AnyPlugin>()
    const ordered: PluginDefinition[] = []
    const load = (source: PluginSource): Promise<AnyPlugin> => {
        let task = resolved.get(source)
        if (!task) {
            task = Promise.resolve().then(async () => {
                const value = await (typeof source === 'function' ? source() : source)
                const isPlugin = (candidate: unknown): candidate is AnyPlugin =>
                    !!candidate && typeof (candidate as AnyPlugin)[pluginDefinition] === 'function'
                const plugin = isPlugin(value) ? value : (value as PluginModule<AnyPlugin> | undefined)?.default
                if (!isPlugin(plugin)) throw new PluginError('INVALID_PLUGIN', 'Expected a transport-free Yabai, YabaiPlugin, or a module with a default plugin export')
                return plugin
            })
            resolved.set(source, task)
        }
        return task
    }
    // Iterative DFS: avoids recursive JS stack use for large dependency graphs.
    type Frame = { plugin: AnyPlugin; definition: PluginDefinition; next: number }
    const stack: Frame[] = []
    const enter = (plugin: AnyPlugin) => {
        const definition = plugin[pluginDefinition]()
        const { name } = definition
        const other = names.get(name)
        if (other && other !== plugin) throw new PluginError('PLUGIN_CONFLICT', `Different plugin declarations share name: ${name}`)
        if (active.has(plugin)) throw new PluginError('PLUGIN_CYCLE', `Plugin dependency cycle: ${[...stack.map(frame => frame.definition.name), name].join(' -> ')}`)
        if (done.has(plugin)) return
        if (names.size >= 10_000 && !other) throw new PluginError('INVALID_PLUGIN', 'Plugin graph exceeds 10000 distinct plugins')
        names.set(name, plugin)
        active.add(plugin)
        edges?.set(name, [])
        stack.push({ plugin, definition, next: 0 })
    }
    for (const source of sources) {
        enter(await load(source))
        while (stack.length) {
            const frame = stack[stack.length - 1]!
            if (frame.next < frame.definition.dependencies.length) {
                const dependency = await load(frame.definition.dependencies[frame.next++]!)
                edges?.get(frame.definition.name)?.push(dependency[pluginDefinition]().name)
                enter(dependency)
            } else {
                stack.pop()
                active.delete(frame.plugin)
                done.add(frame.plugin)
                ordered.push(frame.definition)
            }
        }
    }
    return ordered
}
