import type { WASocket } from 'baileys'

import { EMPTY_STRING } from '../constants.js'
import type { Yabai } from '../yabai/yabai.js'
import type {
    AnyCommand,
    AnyYabaiContext,
    AnyYabaiMessage,
    CommandConfig,
    CompositionCheck,
    ContextExtension,
    ContextKeys,
    NewFieldName,
    ReservedContextKey,
    YabaiDeriveContext,
    YabaiErrorContext,
    MaybePromise,
    YabaiCommandAfterHandler,
    CommandMetadata,
    HookContainer,
    HookStore,
    InferOptions,
    YabaiCommandHandler,
    YabaiCommandHears,
    YabaiCommandMatchResult,
    YabaiCommandOnError,
    YabaiCommandScope,
    YabaiContext,
    YabaiContextRedirect,
    MaybeArray,
    Option,
    Prettify,
    ScopeAssignable,
    SingletonBase,
} from '../types/index.js'
import {
    mergeHooks,
    mergeMeta,
    mergePattern,
    normalizeArray,
} from '../utils/index.js'

import { createHookContainers, PRIORITY, SUB_HOOK_EVENTS } from './hooks.js'
import { buildPrefixCacheKey, NO_PREFIX_LIST, normalizePrefixes, sortPrefixesDesc } from './prefix.js'
import { invalidateRouting } from './routing-state.js'
import type { RoutingInfo } from './routing-state.js'
import type { PrefixCache } from './prefix.js'
import { sendCommandResponse } from './response.js'
import type { RuntimeMetadata } from './metadata.js'
import { matchCommand } from './matcher.js'
import { buildContext, createRedirectFunction, redirectPath } from './context.js'
import { assertContextKey, assertNewKeys, extendContext, assertScopeNarrowing } from './context-fields.js'
import { ExecutionError, isExecutionControl, type ExecutionControl, type Guard, type PolicyContext, type ExecutionOutcome } from './control.js'
import { createRatePolicy, type RatePolicy, type RateLimitOptions, type CooldownOptions } from './policy.js'
import { executeCommand, processHearsHooks } from './executor.js'
import { assertSchemaEntries, createArgumentValidator, createOptionValidator } from './validation.js'

export class Command<
    const in out Scope extends YabaiCommandScope = 'all',
    const in out Metadata extends CommandMetadata<YabaiCommandScope> = {
        prefix: ''
        pattern: ''
        name: ''
        display: ''
        category: ''
        permissions: 'all'
        description: ''
        aliases: []
        tags: []
        handler: unknown
        subcommand: {}
    },
    const in out Singleton extends SingletonBase = {
        decorator: {}
        derive: {}
        store: {}
        resolve: {}
        options: {}
        arguments: {}
        subcommands: {}
    },
> {
    // Phantom types
    declare '~Scope': Scope
    declare '~Singleton': Singleton
    declare '~Metadata': Metadata

    // ---------------------------------------------------------------------------
    // Metadata
    // ---------------------------------------------------------------------------
    #metadata!: RuntimeMetadata<Scope>
    #metadataView!: RuntimeMetadata<Scope>
    #exactNames: readonly string[] | null = Object.freeze([])
    #externalMetadata = false
    #routingObserved = false

    get meta(): RuntimeMetadata<Scope> { return this.#metadataView }

    set meta(value: RuntimeMetadata<Scope>) {
        // An externally retained object can be mutated without going through us.
        this.#externalMetadata = true
        this.#exactNames = null
        this.#metadata = value
        this.#metadataView = value
        this.routingChanged()
    }

    private routingChanged(): void {
        if (this.#routingObserved) invalidateRouting()
    }

    private setMetadata(value: RuntimeMetadata<Scope>): void {
        this.#metadata = value
        const exposePattern = () => {
            if (this.#metadata === value && this.#exactNames !== null && value.pattern) {
                // RegExp objects are mutable (e.g. compile/exec). Once exposed,
                // use the normal matcher rather than assuming literal semantics.
                this.#exactNames = null
                this.routingChanged()
            }
        }
        this.#metadataView = new Proxy(value, {
            get: (target, key, receiver) => {
                if (key === 'pattern') exposePattern()
                return Reflect.get(target, key, receiver)
            },
            getOwnPropertyDescriptor: (target, key) => {
                if (key === 'pattern') exposePattern()
                return Reflect.getOwnPropertyDescriptor(target, key)
            },
            set: (target, key, next) => {
                const ok = Reflect.set(target, key, next)
                if (ok && target === this.#metadata && (key === 'prefix' || key === 'pattern')) {
                    if (key === 'pattern') this.#exactNames = null
                    this.routingChanged()
                }
                return ok
            },
            defineProperty: (target, key, descriptor) => {
                const ok = Reflect.defineProperty(target, key, descriptor)
                if (ok && target === this.#metadata && (key === 'prefix' || key === 'pattern')) {
                    this.#externalMetadata = true
                    this.routingChanged()
                }
                return ok
            },
            deleteProperty: (target, key) => {
                const ok = Reflect.deleteProperty(target, key)
                if (ok && target === this.#metadata && (key === 'prefix' || key === 'pattern')) {
                    this.#externalMetadata = true
                    this.routingChanged()
                }
                return ok
            },
        })
    }

    /** @internal Null means dispatch through the original command matcher. */
    getRoutingInfo(): RoutingInfo | null {
        this.#routingObserved = true
        if (this.#externalMetadata || this.#exactNames === null || this.event.hears?.length ||
            Object.getPrototypeOf(this) !== Command.prototype || this.handle !== Command.prototype.handle) return null
        return { prefix: this.#metadata.prefix, names: this.#exactNames }
    }

    // ---------------------------------------------------------------------------
    // Mutable State
    // ---------------------------------------------------------------------------
    protected singleton = { decorator: {}, derive: {}, store: {}, resolve: {}, options: {}, arguments: {}, subcommands: {} } as SingletonBase
    handler: YabaiCommandHandler<Scope, Metadata, Singleton>[] = []

    private event: Partial<HookStore> = {}
    private subcommands = new Map<string, AnyCommand>()
    private parent?: AnyCommand
    // Kept separate from generic before hooks so priorities cannot move security stages.
    private earlyGuards: Guard<PolicyContext<Scope>>[] = []
    private resolvedGuards: Guard<YabaiContext<Scope, Metadata, Singleton>>[] = []
    private ratePolicies: RatePolicy[] = []
    private finalizers: ((ctx: YabaiErrorContext<Scope, Metadata, Singleton>, outcome: ExecutionOutcome) => MaybePromise<void>)[] = []

    // ---------------------------------------------------------------------------
    // Caches
    // ---------------------------------------------------------------------------
    private _localPrefixCache: PrefixCache | null = null
    private _globalPrefixCache: PrefixCache | null = null
    private _displayCache: string | null = null
    private _subcommandsCache: Readonly<Singleton['subcommands']> | null = null
    private _dirtyHooks = new Set<keyof HookStore>()

    constructor(config: CommandConfig<Scope>)
    constructor(...args: [Scope] extends ['all'] ? [config?: Partial<CommandConfig<Scope>>] : [config: CommandConfig<Scope>])
    constructor(config: Partial<CommandConfig<Scope>> = {}) {
        assertScopeNarrowing('all', config.scope ?? 'all')
        // Preserve the original enumerable own metadata property.
        Object.defineProperty(this, 'meta', {
            ...Object.getOwnPropertyDescriptor(Command.prototype, 'meta'),
            enumerable: true,
            configurable: false,
        })
        this.setMetadata({
            name: EMPTY_STRING,
            description: EMPTY_STRING,
            category: EMPTY_STRING,
            pattern: undefined,
            scope: config.scope ?? ('all' as Scope),
            prefix: EMPTY_STRING,
            usage: new Set(),
            permissions: new Set(['all']),
            tags: new Set(),
            aliases: new Set(),
            options: new Map(),
            arguments: new Map(),
        })
    }

    get decorator(): Singleton['decorator'] {
        return this.singleton.decorator as Singleton['decorator']
    }


    get store(): Singleton['store'] {
        return this.singleton.store as Singleton['store']
    }

    // =========================================================================
    // Builder API — Fluent setters
    // =========================================================================

    name<N extends string>(
        name: N,
    ): Command<
        Scope,
        {
            prefix: Metadata['prefix']
            name: N
            pattern: `${Metadata['prefix'] extends undefined ? '' : Metadata['prefix']}${N}`
            display: Metadata['display']
            category: Metadata['category']
            permissions: Metadata['permissions']
            aliases: Metadata['aliases']
            tags: Metadata['tags']
            description: Metadata['description']
            handler: Metadata['handler']
            subcommand: Metadata['subcommand']
        },
        Singleton
    > {
        this.meta.name = name
        this.#metadata.pattern = mergePattern(name, ...this.meta.aliases)
        this.#exactNames = Object.freeze([...new Set([name, ...this.meta.aliases])])
        this.routingChanged()
        this.invalidateDisplayCache()
        return this as any
    }

    usage<H extends string[]>(
        ...help: H
    ): Command<
        Scope,
        {
            prefix: Metadata['prefix']
            name: Metadata['name']
            pattern: Metadata['pattern']
            display: Metadata['display'] | H[number]
            category: Metadata['category']
            permissions: Metadata['permissions']
            aliases: Metadata['aliases']
            tags: Metadata['tags']
            description: Metadata['description']
            handler: Metadata['handler']
            subcommand: Metadata['subcommand']
        },
        Singleton
    > {
        help.forEach((h) => this.meta.usage.add(h))
        this.invalidateDisplayCache()
        return this as any
    }

    category<C extends string>(
        category: C,
    ): Command<
        Scope,
        {
            prefix: Metadata['prefix']
            name: Metadata['name']
            pattern: Metadata['pattern']
            display: Metadata['display']
            category: C
            permissions: Metadata['permissions']
            aliases: Metadata['aliases']
            tags: Metadata['tags']
            description: Metadata['description']
            handler: Metadata['handler']
            subcommand: Metadata['subcommand']
        },
        Singleton
    > {
        this.meta.category = category
        return this as any
    }

    description<D extends string>(
        description: D,
    ): Command<
        Scope,
        {
            prefix: Metadata['prefix']
            name: Metadata['name']
            pattern: Metadata['pattern']
            display: Metadata['display']
            category: Metadata['category']
            permissions: Metadata['permissions']
            aliases: Metadata['aliases']
            tags: Metadata['tags']
            description: D
            handler: Metadata['handler']
            subcommand: Metadata['subcommand']
        },
        Singleton
    > {
        this.meta.description = description
        return this as any
    }

    prefix<P extends string | false>(
        prefix: P,
    ): Command<
        Scope,
        {
            prefix: P extends false ? '' : P
            name: Metadata['name']
            pattern: Metadata['pattern']
            display: Metadata['display']
            category: Metadata['category']
            permissions: Metadata['permissions']
            aliases: Metadata['aliases']
            tags: Metadata['tags']
            description: Metadata['description']
            handler: Metadata['handler']
            subcommand: Metadata['subcommand']
        },
        Singleton
    > {
        this.meta.prefix = prefix
        this._localPrefixCache = null
        return this as any
    }

    alias<A extends readonly string[]>(
        ...aliases: A
    ): Command<
        Scope,
        {
            prefix: Metadata['prefix']
            name: Metadata['name']
            pattern: Metadata['pattern']
            display: Metadata['display']
            category: Metadata['category']
            permissions: Metadata['permissions']
            aliases: [...Metadata['aliases'], ...A]
            tags: Metadata['tags']
            description: Metadata['description']
            handler: Metadata['handler']
            subcommand: Metadata['subcommand']
        },
        Singleton
    > {
        aliases.forEach((a) => this.meta.aliases.add(a))
        this.#metadata.pattern = mergePattern(this.#metadata.pattern, ...aliases)
        if (this.#exactNames !== null) this.#exactNames = Object.freeze([...new Set([...this.#exactNames, ...aliases])])
        this.routingChanged()
        return this as any
    }

    tags<T extends readonly string[]>(
        ...tags: T
    ): Command<
        Scope,
        {
            prefix: Metadata['prefix']
            name: Metadata['name']
            pattern: Metadata['pattern']
            display: Metadata['display']
            category: Metadata['category']
            permissions: Metadata['permissions']
            aliases: Metadata['aliases']
            tags: [...Metadata['tags'], ...T]
            description: Metadata['description']
            handler: Metadata['handler']
            subcommand: Metadata['subcommand']
        },
        Singleton
    > {
        tags.forEach((t) => this.meta.tags.add(t))
        return this as any
    }

    scope<S extends YabaiCommandScope>(scope: S & ScopeAssignable<Scope, S>, hint?: string): Command<S, Metadata, Singleton> {
        assertScopeNarrowing(this.meta.scope, scope)
        this.meta.scope = scope as unknown as Scope
        this.meta.scopeHint = hint
        return this as any
    }

    setHidden<Hidden extends boolean>(
        hidden: Hidden,
    ): Command<
        Scope,
        {
            prefix: Metadata['prefix']
            name: Metadata['name']
            pattern: Metadata['pattern']
            display: Hidden extends true ? undefined : Metadata['display']
            category: Metadata['category']
            permissions: Metadata['permissions']
            aliases: Metadata['aliases']
            tags: Metadata['tags']
            description: Metadata['description']
            handler: Metadata['handler']
            subcommand: Metadata['subcommand']
        },
        Singleton
    > {
        if (hidden) {
            this.meta.usage.clear()
            this.invalidateDisplayCache()
        }
        return this as any
    }

    // =========================================================================
    // Hook Registration
    // =========================================================================

    /** Inherited, pre-validation policy; only message-level fields are available. */
    guard(fn: Guard<PolicyContext<Scope>>): this {
        if (typeof fn !== 'function') throw new TypeError('Guard must be a function')
        this.earlyGuards.push(fn)
        return this
    }

    /** Leaf-only authorization after validation and resolution. */
    authorize(fn: Guard<YabaiContext<Scope, Metadata, Singleton>>): this {
        if (typeof fn !== 'function') throw new TypeError('Guard must be a function')
        if (this.subcommands.size) throw new ExecutionError('INVALID_POLICY', 'Resolved authorization requires a leaf command')
        this.resolvedGuards.push(fn)
        return this
    }

    rateLimit(options: RateLimitOptions): this {
        this.ratePolicies.push(createRatePolicy(options))
        return this
    }

    cooldown(options: CooldownOptions): this {
        return this.rateLimit({ ...options, limit: 1 })
    }

    /** Runs once per matched execution, including denials and handled failures. */
    onFinally(fn: (ctx: YabaiErrorContext<Scope, Metadata, Singleton>, outcome: ExecutionOutcome) => MaybePromise<void>): this {
        if (typeof fn !== 'function') throw new TypeError('Finalizer must be a function')
        this.finalizers.push(fn)
        return this
    }

    onBeforeAction<Fn extends YabaiCommandHandler<Scope, Metadata, Singleton>>(
        fn: Fn,
        priority: number = PRIORITY.BEFORE_ACTION,
    ): Command<Scope, Metadata, Singleton> {
        if (!Number.isFinite(priority) || priority < PRIORITY.BEFORE_ACTION) throw new RangeError('Before-action priority must follow validation and resolution')
        this.pushHooks('beforeHandle', createHookContainers(fn, undefined, priority))
        return this as any
    }

    onAfterAction<Fn extends YabaiCommandAfterHandler<Scope, Metadata, Singleton>>(
        fn: Fn,
    ): Command<Scope, Metadata, Singleton> {
        this.pushHooks('afterHandle', createHookContainers(fn))
        return this as any
    }

    onError<Fn extends YabaiCommandOnError<Scope, Error, Metadata, Singleton>>(
        fn: Fn,
    ): Command<Scope, Metadata, Singleton> {
        this.pushHooks('error', createHookContainers(fn))
        return this as any
    }

    hears<const Hears extends YabaiCommandHears<Scope>>(
        fn: Hears,
    ): Command<Scope, Metadata, Singleton> {
        this.pushHooks('hears', createHookContainers(fn))
        return this as any
    }

    resolve<const R extends Record<string, unknown> = {}>(
        resolver: (ctx: YabaiContext<Scope, Metadata, Singleton>) => ContextExtension<R, Singleton> | ExecutionControl | Promise<ContextExtension<R, Singleton> | ExecutionControl>,
    ): Command<
        Scope,
        Metadata,
        {
            decorator: Singleton['decorator']
            resolve: Singleton['resolve'] & R
            options: Singleton['options']
            arguments: Singleton['arguments']
            derive: Singleton['derive']
            store: Singleton['store']
            subcommands: Singleton['subcommands']
        }
    > {
        this.pushHooks('beforeHandle', createHookContainers(resolver, 'resolve', PRIORITY.RESOLVE))
        return this as any
    }

    arguments<
        const Arguments extends Record<string, Option>,
    >(
        args: Arguments & Record<Extract<keyof Arguments, keyof Singleton['arguments']>, never>,
    ): Command<
        Scope,
        Metadata,
        {
            resolve: Singleton['resolve']
            decorator: Singleton['decorator']
            options: Singleton['options']
            arguments: Prettify<Singleton['arguments'] & InferOptions<Scope, Arguments>>
            derive: Singleton['derive']
            store: Singleton['store']
            subcommands: Singleton['subcommands']
        }
    > {
        const entries = Object.entries(args) as [string, Option][]
        if (entries.length === 0) return this as any

        assertSchemaEntries('arguments', this.meta.arguments, entries)
        entries.forEach(([name, option]) => this.meta.arguments.set(name, option))

        const handler = createArgumentValidator<Scope, Metadata, Singleton>(entries)

        this.pushHooks('beforeHandle', createHookContainers(handler, 'arguments', PRIORITY.ARGUMENTS))
        return this as any
    }

    options<
        const Flags extends Record<string, Option>,
    >(
        options: Flags & Record<Extract<keyof Flags, keyof Singleton['options']>, never>,
    ): Command<
        Scope,
        Metadata,
        {
            resolve: Singleton['resolve']
            decorator: Singleton['decorator']
            options: Singleton['options'] & InferOptions<Scope, Flags>
            arguments: Singleton['arguments']
            derive: Singleton['derive']
            store: Singleton['store']
            subcommands: Singleton['subcommands']
        }
    > {
        const entries = Object.entries(options) as [string, Option][]
        if (entries.length === 0) return this as any
        assertSchemaEntries('options', this.meta.options, entries)
        entries.forEach(([name, flag]) => this.meta.options.set(name, flag))

        const handler = createOptionValidator<Scope, Metadata, Singleton>(entries)

        this.pushHooks('beforeHandle', createHookContainers(handler, 'options', PRIORITY.OPTIONS))
        return this as any
    }

    action<Handler extends YabaiCommandHandler<Scope, Metadata, Singleton>>(
        handler: Handler | string,
    ): Command<Scope, Prettify<Omit<Metadata, 'handler'> & { handler: Handler }>, Singleton> {
        if (typeof handler === 'string') {
            this.handler.push(async () => handler as Awaited<ReturnType<Handler>>)
        } else {
            this.handler.push(handler)
        }
        return this as any
    }

    decorate<const Name extends string, Value>(
        name: NewFieldName<Name, ReservedContextKey | ContextKeys<Singleton>>,
        value: Value,
    ): Command<
        Scope,
        Metadata,
        {
            decorator: Singleton['decorator'] & { [name in Name]: Value }
            resolve: Singleton['resolve']
            options: Singleton['options']
            arguments: Singleton['arguments']
            derive: Singleton['derive']
            store: Singleton['store']
            subcommands: Singleton['subcommands']
        }
    > {
        assertContextKey(name)
        assertNewKeys(this.singleton.decorator, [name], 'decorator')
        this.singleton.decorator[name] = value
        return this as any
    }


    state<const Name extends string, Value>(
        name: NewFieldName<Name, keyof Singleton['store'] | keyof Object | '__proto__' | 'prototype' | 'constructor'>,
        value: Value,
    ): Command<Scope, Metadata, Prettify<Omit<Singleton, 'store'> & { store: Singleton['store'] & Record<Name, Value> }>> {
        assertNewKeys(this.singleton.store, [name], 'state')
        this.singleton.store[name] = value
        return this as any
    }

    derive<const R extends Record<string, unknown> = {}>(
        fn: (ctx: YabaiDeriveContext<Scope, Metadata, Singleton>) => ContextExtension<R, Singleton> | ExecutionControl | Promise<ContextExtension<R, Singleton> | ExecutionControl>,
    ): Command<
        Scope,
        Metadata,
        {
            decorator: Singleton['decorator']
            resolve: Singleton['resolve']
            options: Singleton['options']
            arguments: Singleton['arguments']
            derive: Singleton['derive'] & R
            store: Singleton['store']
            subcommands: Singleton['subcommands']
        }
    > {
        const handler = async (ctx: YabaiDeriveContext<Scope, Metadata, Singleton>) => {
            const result = await fn(ctx)
            if (isExecutionControl(result)) return result
            extendContext(ctx, result)
            return undefined
        }

        this.pushHooks(
            'beforeHandle',
            createHookContainers(handler as any, undefined, PRIORITY.DERIVE),
        )
        return this as any
    }

    use<NewCommand extends AnyCommand>(
        cmd: NewCommand,
        ...check: CompositionCheck<Singleton, NewCommand['~Singleton'], Scope, NewCommand['~Scope']>
    ): Command<
        Scope extends 'all' ? NewCommand['~Scope'] : Scope,
        {
            prefix: Metadata['prefix']
            name: Metadata['name']
            pattern: Metadata['pattern']
            display: Metadata['display']
            category: NewCommand['~Metadata']['category'] extends ''
            ? Metadata['category']
            : Metadata['category'] extends ''
            ? NewCommand['~Metadata']['category']
            : Metadata['category']
            permissions: Metadata['permissions']
            aliases: Metadata['aliases']
            tags: [...Metadata['tags'], ...NewCommand['~Metadata']['tags']]
            description: Metadata['description']
            handler: Metadata['handler']
            subcommand: Metadata['subcommand']
        },
        {
            decorator: Prettify<Singleton['decorator'] & NewCommand['~Singleton']['decorator']>
            resolve: Prettify<Singleton['resolve'] & NewCommand['~Singleton']['resolve']>
            options: Prettify<Singleton['options']> & NewCommand['~Singleton']['options']
            arguments: Prettify<Singleton['arguments']> & NewCommand['~Singleton']['arguments']
            derive: Prettify<Singleton['derive'] & NewCommand['~Singleton']['derive']>
            store: Prettify<Singleton['store'] & NewCommand['~Singleton']['store']>
            subcommands: Prettify<
                Singleton['subcommands'] & NewCommand['~Singleton']['subcommands']
            >
        }
    > {
        if (this.meta.scope !== 'all' && cmd.meta.scope !== 'all' && this.meta.scope !== cmd.meta.scope) {
            throw new Error('Cannot compose commands with incompatible scopes')
        }
        if ((cmd as AnyCommand) === this) throw new TypeError('Cannot compose a command with itself')
        // Copying mounted instances would retain the source parent and bypass receiver policies.
        if (cmd.parent || cmd.subcommands.size) throw new ExecutionError('INVALID_POLICY', 'Compose only unmounted leaf extensions')
        if (this.subcommands.size && cmd.resolvedGuards.length) throw new ExecutionError('INVALID_POLICY', 'Resolved authorization requires a leaf command')
        assertSchemaEntries('arguments', this.meta.arguments, [...cmd.meta.arguments])
        assertSchemaEntries('options', this.meta.options, [...cmd.meta.options])
        for (const key of Reflect.ownKeys(cmd.singleton.decorator)) assertContextKey(key)
        assertNewKeys(this.singleton.decorator, Object.keys(cmd.singleton.decorator), 'decorator')
        assertNewKeys(this.singleton.store, Object.keys(cmd.singleton.store), 'state')
        // Keep the receiving command’s routing identity and merge extension data.
        const { name, pattern, prefix, scope, scopeHint, description, aliases, usage, permissions, category } = this.#metadata
        const merged = mergeMeta(this.#metadata, cmd.#metadata)
        Object.assign(merged, { name, pattern, prefix, scope: scope === 'all' ? cmd.meta.scope : scope, scopeHint, description, aliases, usage, permissions, category: category || cmd.meta.category })
        if (this.#externalMetadata) this.#exactNames = null
        this.#externalMetadata = false
        this.setMetadata(merged)
        this.routingChanged()
        this._localPrefixCache = null
        this._globalPrefixCache = null
        this.invalidateDisplayCache()
        this.event = mergeHooks(this.event, cmd.event)
        this.earlyGuards.push(...cmd.earlyGuards)
        this.resolvedGuards.push(...cmd.resolvedGuards)
        this.ratePolicies.push(...cmd.ratePolicies)
        this.finalizers.push(...cmd.finalizers)
        this.markAllHooksDirty()
        // Keep the receiving store object stable; values are shared by reference, not deep-merged.
        Object.assign(this.singleton.decorator, cmd.singleton.decorator)
        Object.assign(this.singleton.store, cmd.singleton.store)
        return this as any
    }

    merge<NewCommand extends AnyCommand>(
        cmd: NewCommand,
        ...check: CompositionCheck<Singleton, NewCommand['~Singleton'], Scope, NewCommand['~Scope']>
    ): Command<
        Scope extends 'all' ? NewCommand['~Scope'] : Scope,
        {
            prefix: Metadata['prefix']
            name: Metadata['name']
            pattern: Metadata['pattern']
            display: Metadata['display']
            category: Metadata['category'] extends '' ? NewCommand['~Metadata']['category'] : Metadata['category']
            permissions: Metadata['permissions']
            aliases: Metadata['aliases']
            tags: [...Metadata['tags'], ...NewCommand['~Metadata']['tags']]
            description: Metadata['description']
            handler: Metadata['handler']
            subcommand: Metadata['subcommand']
        },
        {
            decorator: Prettify<Singleton['decorator'] & NewCommand['~Singleton']['decorator']>
            resolve: Prettify<Singleton['resolve'] & NewCommand['~Singleton']['resolve']>
            options: Prettify<Singleton['options']> & NewCommand['~Singleton']['options']
            arguments: Prettify<Singleton['arguments']> & NewCommand['~Singleton']['arguments']
            derive: Prettify<Singleton['derive'] & NewCommand['~Singleton']['derive']>
            store: Prettify<Singleton['store'] & NewCommand['~Singleton']['store']>
            subcommands: Prettify<
                Singleton['subcommands'] & NewCommand['~Singleton']['subcommands']
            >
        }
    > {
        this.use(cmd, ...check)
        this.handler.push(...cmd.handler)
        return this as any
    }

    mount<SubCommand extends AnyCommand>(
        input: (SubCommand | ((sub: Command<Scope>) => SubCommand)) & ScopeAssignable<Scope, SubCommand['~Scope']>,
    ): Command<
        Scope,
        {
            prefix: Metadata['prefix']
            name: Metadata['name']
            pattern: Metadata['pattern']
            display: Metadata['display']
            category: Metadata['category']
            permissions: Metadata['permissions']
            aliases: Metadata['aliases']
            tags: Metadata['tags']
            description: Metadata['description']
            handler: Metadata['handler']
            subcommand: Metadata['subcommand'] & {
                [K in SubCommand['~Metadata']['name']]: SubCommand['~Metadata']
            }
        },
        {
            decorator: Singleton['decorator']
            resolve: Singleton['resolve']
            options: Singleton['options']
            arguments: Singleton['arguments']
            derive: Singleton['derive']
            store: Singleton['store']
            subcommands: Singleton['subcommands'] & {
                [K in SubCommand['~Metadata']['name']]: SubCommand
            }
        }
    > {
        if (this.resolvedGuards.length) throw new ExecutionError('INVALID_POLICY', 'Resolved authorization requires a leaf command')
        const result = typeof input === 'function' ? input(new Command<Scope>({ scope: this.meta.scope })) : input
        for (let current: AnyCommand | undefined = this; current; current = current.parent) {
            if (current === result) throw new Error('Cannot mount a command onto itself or its descendant')
        }
        if (result.parent && result.parent !== this) throw new Error('Subcommand already has a parent')
        if (!result.handler?.length) throw new Error('Subcommand must have a handler')
        if (!result.meta.name) throw new Error('Subcommand must have a name')

        assertScopeNarrowing(this.meta.scope, result.meta.scope)
        if (this.subcommands.has(result.meta.name)) throw new TypeError(`Duplicate subcommand: ${result.meta.name}`)
        result.parent = this
        this.subcommands.set(result.meta.name, result)
        this._subcommandsCache = null

        return this as any
    }


    getDisplay(): string {
        if (this._displayCache !== null) return this._displayCache

        this._displayCache =
            this.meta.usage.size > 0 ? Array.from(this.meta.usage).join('\n').trim() : this.meta.name

        return this._displayCache
    }

    getSiblings(): Map<string, AnyCommand> {
        if (!this.parent) return new Map()

        const siblings = new Map<string, AnyCommand>()
        for (const [name, cmd] of this.parent.subcommands) {
            if (cmd !== this) siblings.set(name, cmd)
        }
        return siblings
    }

    getParent(): AnyCommand | undefined {
        return this.parent
    }

    getSubcommands(): Readonly<Singleton['subcommands']> {
        if (this._subcommandsCache) return this._subcommandsCache

        this._subcommandsCache = Object.freeze(Object.fromEntries(
            this.subcommands.entries(),
        )) as Readonly<Singleton['subcommands']>
        return this._subcommandsCache
    }


    async handle(
        yabai: Yabai,
        message: AnyYabaiMessage,
        conn: WASocket,
        prefix: MaybeArray<string>,
    ): Promise<YabaiCommandMatchResult | void> {
        if (!this.acceptsScope(message.kind)) return

        // Hears hooks can consume the message before command matching
        if (await processHearsHooks(message, this.getHooks('hears'))) return

        const match = this.matchCommand(message, prefix)
        if (!match) return

        const target: AnyCommand = match.subcommand ?? this
        if (!target.acceptsScope(message.kind)) return
        const context = this.buildContext(yabai, message, match, conn)
        await this.runCommand(target, context as AnyYabaiContext)

        return match
    }

    private acceptsScope(kind: AnyYabaiMessage['kind']): boolean {
        for (let current: AnyCommand | undefined = this; current; current = current.parent) {
            if (current.meta.scope !== 'all' && current.meta.scope !== kind) return false
        }
        return true
    }

    public async runCommand(target: AnyCommand, context: AnyYabaiContext): Promise<void> {
        if (!target.acceptsScope(context.kind)) return
        const ancestors: AnyCommand[] = []
        for (let current: AnyCommand | undefined = target; current; current = current.parent) ancestors.unshift(current)
        await executeCommand(target, context, {
            getHooks: event => target.getHooks(event),
            respond: (ctx, result) => target.maybeResponse(ctx, result),
            earlyGuards: [...new Set(ancestors.flatMap(command => command.earlyGuards))],
            resolvedGuards: [...target.resolvedGuards],
            policies: ancestors.flatMap(command => command.ratePolicies),
            finalizers: [...target.finalizers],
        })
    }

    protected buildContext(
        yabai: Yabai,
        msg: AnyYabaiMessage,
        cmdMatch: YabaiCommandMatchResult,
        conn: WASocket,
    ): YabaiContext<Scope, Metadata, Singleton> {
        const target: AnyCommand = cmdMatch.subcommand ?? this
        return buildContext(target, yabai, msg, cmdMatch, conn,
            target.createRedirectFunction(yabai, msg.clone() as AnyYabaiMessage, cmdMatch, conn, redirectPath(msg, target)),
        ) as unknown as YabaiContext<Scope, Metadata, Singleton>
    }

    private matchCommand(msg: AnyYabaiMessage, globalPrefix: MaybeArray<string>): YabaiCommandMatchResult | null {
        const pattern = this.#metadata.pattern
        if (!pattern) return null
        return matchCommand(
            this, msg, pattern, this.resolvePrefixes(globalPrefix),
            (command, name) => command.subcommands.get(name),
        )
    }

    // =========================================================================
    // Response Handling
    // =========================================================================

    protected async maybeResponse(ctx: YabaiContext<any, any, any>, result: unknown): Promise<void> {
        await sendCommandResponse(ctx, result, (context, item) => this.maybeResponse(context, item))
    }

    on<Event extends keyof HookStore>(
        event: Event,
        handlers: MaybeArray<Extract<HookStore[Event], HookContainer[]>[0]['fn']>,
        priority = 100,
    ): this {
        const handler = normalizeArray(handlers)
        const isSubHook = SUB_HOOK_EVENTS.has(event as string)
        const targetEvent = (isSubHook ? 'beforeHandle' : event) as keyof HookStore
        const subType = isSubHook ? (event as HookContainer['subType']) : undefined

        if (
            targetEvent === 'beforeHandle' ||
            targetEvent === 'afterHandle' ||
            targetEvent === 'error' ||
            targetEvent === 'hears'
        ) {
            this.pushHooks(targetEvent, createHookContainers(handler, subType, priority))
        }

        return this
    }

    private getHooks<E extends keyof HookStore>(event: E): HookStore[E] | undefined {
        const list = this.event[event]
        if (!list?.length) return undefined

        if (this._dirtyHooks.has(event)) {
            ; (list as any[]).sort((a: any, b: any) => a.priority - b.priority)
            this._dirtyHooks.delete(event)
        }

        return list
    }

    private pushHooks<E extends keyof HookStore>(event: E, containers: HookContainer[]): void {
        const store = (this.event[event] ??= [] as any)
        store.push(...(containers as any))
        this._dirtyHooks.add(event)
        if (event === 'hears' && containers.length) this.routingChanged()
    }

    private createRedirectFunction(
        yabai: Yabai,
        msg: AnyYabaiMessage,
        cmdMatch: YabaiCommandMatchResult,
        conn: WASocket,
        path: readonly AnyCommand[],
    ): YabaiContextRedirect {
        return createRedirectFunction(yabai, msg, cmdMatch, conn, path, {
            acceptsScope: (command, kind) => command.acceptsScope(kind),
            buildContext: (command, bot, message, match, socket) => command.buildContext(bot, message, match, socket) as AnyYabaiContext,
        })
    }

    private resolvePrefixes(globalPrefix: MaybeArray<string>): readonly string[] {
        const localPrefix = this.#metadata.prefix

        if (localPrefix === false) {
            return NO_PREFIX_LIST as string[]
        }

        if (localPrefix === EMPTY_STRING) {
            return this.getGlobalPrefixes(globalPrefix)
        }

        return this.getLocalPrefixes(localPrefix)
    }

    private getLocalPrefixes(localPrefix: MaybeArray<string>): readonly string[] {
        const key = buildPrefixCacheKey(localPrefix)
        if (this._localPrefixCache?.key === key) return this._localPrefixCache.result
        const result = sortPrefixesDesc(normalizePrefixes(localPrefix))
        this._localPrefixCache = { key, result }
        return result
    }

    private getGlobalPrefixes(globalPrefix: MaybeArray<string>): readonly string[] {
        const key = buildPrefixCacheKey(globalPrefix)

        if (this._globalPrefixCache?.key === key) {
            return this._globalPrefixCache.result
        }

        const result = sortPrefixesDesc([...normalizePrefixes(globalPrefix)])
        this._globalPrefixCache = { key, result }
        return result
    }

    private markAllHooksDirty(): void {
        this._dirtyHooks.add('beforeHandle')
        this._dirtyHooks.add('afterHandle')
        this._dirtyHooks.add('error')
        this._dirtyHooks.add('hears')
    }

    private invalidateDisplayCache(): void {
        this._displayCache = null
    }
}

export type InferContext<Cmd extends AnyCommand> = YabaiContext<Cmd['~Scope'], Cmd['~Metadata'], Cmd['~Singleton']>
