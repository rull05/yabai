import { describeSchemaTree } from '../schema-tree.js'
import type { ManifestCommand, ManifestField } from '../manifest.js'
import { conversations, finishConversation } from '../conversation.js'
import { ensureScheduler, getScheduler, hasScheduledAncestor, createConcurrencyPolicy, validateTimeout, isCancelled, type ConcurrencyOptions, type ConcurrencyPolicy } from '../scheduler.js'
import { hasActiveTrace, traceSpan, traceStatus, traceDetail } from '../trace.js'
import type { RuntimeConnection } from '../transport/types.js'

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
    ModelRegistry, ModelReference, ResolveModels,
    YabaiCommandHandler,
    YabaiActionHandler,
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
import { hasDeferredGroupContext, prepareGroupContext } from '../message/message.js'
import { constantAction, isContextFreeAction, type ContextRequirement, type ContextRequirementInfo } from './prism.js'
import { buildContext, createRedirectFunction, redirectPath } from './context.js'
import { assertContextKey, assertNewKeys, extendContext, assertScopeNarrowing } from './context-fields.js'
import { ExecutionError, isExecutionControl, type ExecutionControl, type Guard, type PolicyContext, type ExecutionOutcome, type ExecutionStage } from './control.js'
import { createRatePolicy, type RatePolicy, type RateLimitOptions, type CooldownOptions } from './policy.js'
import { executeCommand, processHearsHooks, type ExecutionAccess } from './executor.js'
import { compileExecution, type ExecutionPlan, type ExecutionPlanInfo } from './compiler.js'
import type { ActionWrapper } from './wrapper.js'
import { bindState, type LifecycleVisibility, type ChildSingleton, type ChildGlobal, type ScopeSnapshot, type InheritedApplicationMacros } from './scope.js'
import { expandMacros, macroEntries, mergeMacroDefinitions, MacroError, type AppliedMacro, type RuntimeMacro, type MacroRegistry, type MacroFactory, type MacroConfig, type ConfigurationCheck, type ConfiguredSingleton, type ConfiguredMetadata, type MacroDefinitionCheck, type MacroExpansion, type MacroCompositionCheck } from './macro.js'
import { describeSchema, type SchemaDescription } from '../options.js'
import { modelEntries, resolveModelEntries, mergeModels } from './models.js'
import { normalizeParserPolicy, type ParserPolicy } from '../utils/flags.js'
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
        models: {}
        subcommands: {}
    },
    const in out Visibility extends LifecycleVisibility = 'local',
    const in out Global extends SingletonBase | undefined = undefined,
    const in out Macros extends MacroRegistry = {},
> {
    // Phantom types
    declare '~Scope': Scope
    declare '~Singleton': Singleton
    declare '~Metadata': Metadata
    declare '~Visibility': Visibility
    declare '~Global': Global
    declare '~Macros': Macros
    #models: ReadonlyMap<string, Option> = new Map()
    #macros: ReadonlyMap<string, RuntimeMacro> = new Map()
    #appliedMacros: ReadonlyMap<string, AppliedMacro> = new Map()
    #configuring = false

    // ---------------------------------------------------------------------------
    // Metadata
    // ---------------------------------------------------------------------------
    #metadata!: RuntimeMetadata<Scope>
    #metadataView!: RuntimeMetadata<Scope>
    #exactNames: readonly string[] | null = Object.freeze([])
    #externalMetadata = false
    #hidden = false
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
    protected singleton = { decorator: {}, derive: {}, store: {}, resolve: {}, options: {}, arguments: {}, models: {}, subcommands: {} } as SingletonBase
    handler: YabaiCommandHandler<Scope, Metadata, Singleton>[] = []

    private event: Partial<HookStore> = {}
    private subcommands = new Map<string, AnyCommand>()
    private parent?: AnyCommand
    #visibility: LifecycleVisibility = 'local'
    #globalSnapshot?: ScopeSnapshot
    #applicationMacros?: ReadonlyMap<string, RuntimeMacro>
    #globalApplicationApplied?: ReadonlyMap<string, AppliedMacro>
    #mounting = false
    #mountState?: 'pending' | 'attached' | 'failed'
    // Kept separate from generic before hooks so priorities cannot move security stages.
    #wrappers: ActionWrapper<YabaiContext<Scope, Metadata, Singleton>>[] = []
    private earlyGuards: Guard<PolicyContext<Scope>>[] = []
    private resolvedGuards: Guard<YabaiContext<Scope, Metadata, Singleton>>[] = []
    private ratePolicies: RatePolicy[] = []
    #concurrencyPolicies: ConcurrencyPolicy[] = []
    #timeout?: number
    private finalizers: ((ctx: YabaiErrorContext<Scope, Metadata, Singleton>, outcome: ExecutionOutcome) => MaybePromise<void>)[] = []

    // ---------------------------------------------------------------------------
    // Caches
    // ---------------------------------------------------------------------------
    private _localPrefixCache: PrefixCache | null = null
    private _globalPrefixCache: PrefixCache | null = null
    private _displayCache: string | null = null
    private _subcommandsCache: Readonly<Singleton['subcommands']> | null = null
    #contextRequirement?: ContextRequirement
    #executionRevision = 0
    #planSequence = 0
    #compiled?: { dependencies: readonly [AnyCommand, number][]; handlers: readonly unknown[]; plan: ExecutionPlan }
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
        Singleton, Visibility, Global, Macros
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
        Singleton, Visibility, Global, Macros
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
        Singleton, Visibility, Global, Macros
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
        Singleton, Visibility, Global, Macros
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
        Singleton, Visibility, Global, Macros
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
        Singleton, Visibility, Global, Macros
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
        Singleton, Visibility, Global, Macros
    > {
        tags.forEach((t) => this.meta.tags.add(t))
        return this as any
    }

    scope<S extends YabaiCommandScope>(scope: S & ScopeAssignable<Scope, S>, hint?: string): Command<S, Metadata, Singleton, Visibility, Global, Macros> {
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
        Singleton, Visibility, Global, Macros
    > {
        this.#hidden = hidden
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
        this.#executionRevision++
        return this
    }

    /** Resolved authorization can be exported to every descendant with global visibility. */
    authorize(fn: Guard<YabaiContext<Scope, Metadata, Singleton>>): this {
        if (typeof fn !== 'function') throw new TypeError('Guard must be a function')
        if (this.subcommands.size || this.#mounting) throw new ExecutionError('INVALID_POLICY', 'Resolved authorization requires a leaf command or registration before mounting children')
        this.resolvedGuards.push(fn)
        this.#executionRevision++
        return this
    }

    rateLimit(options: RateLimitOptions): this {
        this.ratePolicies.push(createRatePolicy(options))
        this.#executionRevision++
        return this
    }

    /** Bound concurrent executions of this declaration and its descendants. */
    concurrency(options: ConcurrencyOptions): this {
        this.#concurrencyPolicies.push(createConcurrencyPolicy(options))
        return this
    }

    /** Active execution deadline, inherited as the shortest applicable deadline. */
    timeout(ms: number): this {
        this.#timeout = validateTimeout(ms)
        return this
    }

    cooldown(options: CooldownOptions): this {
        return this.rateLimit({ ...options, limit: 1 })
    }

    /** Runs once per matched execution, including denials and handled failures. */
    onFinally(fn: (ctx: YabaiErrorContext<Scope, Metadata, Singleton>, outcome: ExecutionOutcome) => MaybePromise<void>): this {
        if (typeof fn !== 'function') throw new TypeError('Finalizer must be a function')
        this.assertScopeOpen()
        this.finalizers.push(fn)
        this.#executionRevision++
        return this
    }

    onBeforeAction<Fn extends YabaiCommandHandler<Scope, Metadata, Singleton>>(
        fn: Fn,
        priority: number = PRIORITY.BEFORE_ACTION,
    ): Command<Scope, Metadata, Singleton, Visibility, Global, Macros> {
        if (!Number.isFinite(priority) || priority < PRIORITY.BEFORE_ACTION) throw new RangeError('Before-action priority must follow validation and resolution')
        this.pushHooks('beforeHandle', createHookContainers(fn, undefined, priority))
        return this as any
    }

    onAfterAction<Fn extends YabaiCommandAfterHandler<Scope, Metadata, Singleton>>(
        fn: Fn,
    ): Command<Scope, Metadata, Singleton, Visibility, Global, Macros> {
        this.pushHooks('afterHandle', createHookContainers(fn))
        return this as any
    }

    onError<Fn extends YabaiCommandOnError<Scope, Error, Metadata, Singleton>>(
        fn: Fn,
    ): Command<Scope, Metadata, Singleton, Visibility, Global, Macros> {
        this.pushHooks('error', createHookContainers(fn))
        return this as any
    }

    hears<const Hears extends YabaiCommandHears<Scope>>(
        fn: Hears,
    ): Command<Scope, Metadata, Singleton, Visibility, Global, Macros> {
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
            models: Singleton['models']
            subcommands: Singleton['subcommands']
        }, Visibility, Global, Macros
    > {
        this.pushHooks('beforeHandle', createHookContainers(resolver, 'resolve', PRIORITY.RESOLVE))
        return this as any
    }

    /** Configure the schema-aware input parser; follows ordinary declaration visibility. */
    parser(policy: ParserPolicy): this {
        this.assertScopeOpen()
        this.#metadata.parserPolicy = normalizeParserPolicy({ ...this.#metadata.parserPolicy, ...normalizeParserPolicy(policy) })
        return this
    }

    /** Named reusable schemas, resolved when arguments/options are declared. */
    model<const D extends ModelRegistry>(definitions: D & Record<Extract<keyof D, keyof Singleton['models']>, never>): Command<Scope, Metadata, Omit<Singleton, 'models'> & { models: Singleton['models'] & D }, Visibility, Global, Macros> {
        this.assertScopeOpen()
        this.#models = mergeModels(this.#models, modelEntries(definitions))
        return this as any
    }

    getModelNames(): readonly string[] { return Object.freeze([...this.#models.keys()]) }
    getModelDescriptions(): Readonly<Record<string, SchemaDescription>> {
        return Object.freeze(Object.fromEntries([...this.#models].map(([name, schema]) => [name, describeSchema(schema)])))
    }

    arguments<
        const Arguments extends Record<string, ModelReference<Singleton['models']>>,
    >(
        args: Arguments & Record<Extract<keyof Arguments, keyof Singleton['arguments']>, never>,
    ): Command<
        Scope,
        Metadata,
        {
            resolve: Singleton['resolve']
            decorator: Singleton['decorator']
            options: Singleton['options']
            arguments: Prettify<Singleton['arguments'] & InferOptions<Scope, ResolveModels<Singleton['models'], Arguments>>>
            derive: Singleton['derive']
            store: Singleton['store']
            models: Singleton['models']
            subcommands: Singleton['subcommands']
        }, Visibility, Global, Macros
    > {
        this.assertScopeOpen()
        const entries = resolveModelEntries(this.#models, args)
        if (entries.length === 0) return this as any

        assertSchemaEntries('arguments', this.meta.arguments, entries)
        entries.forEach(([name, option]) => this.meta.arguments.set(name, option))

        const handler = createArgumentValidator<Scope, Metadata, Singleton>(entries)

        this.pushHooks('beforeHandle', createHookContainers(handler, 'arguments', PRIORITY.ARGUMENTS))
        return this as any
    }

    options<
        const Flags extends Record<string, ModelReference<Singleton['models']>>,
    >(
        options: Flags & Record<Extract<keyof Flags, keyof Singleton['options']>, never>,
    ): Command<
        Scope,
        Metadata,
        {
            resolve: Singleton['resolve']
            decorator: Singleton['decorator']
            options: Singleton['options'] & InferOptions<Scope, ResolveModels<Singleton['models'], Flags>>
            arguments: Singleton['arguments']
            derive: Singleton['derive']
            store: Singleton['store']
            models: Singleton['models']
            subcommands: Singleton['subcommands']
        }, Visibility, Global, Macros
    > {
        this.assertScopeOpen()
        const entries = resolveModelEntries(this.#models, options)
        if (entries.length === 0) return this as any
        assertSchemaEntries('options', this.meta.options, entries)
        entries.forEach(([name, flag]) => this.meta.options.set(name, flag))

        const handler = createOptionValidator<Scope, Metadata, Singleton>(entries)

        this.pushHooks('beforeHandle', createHookContainers(handler, 'options', PRIORITY.OPTIONS))
        return this as any
    }

    action<const Text extends string>(
        handler: Text,
    ): Command<Scope, Prettify<Omit<Metadata, 'handler'> & {
        handler: YabaiActionHandler<Scope, Metadata, Singleton, Promise<Text>>
    }>, Singleton, Visibility, Global, Macros>
    action<Result>(
        handler: YabaiActionHandler<Scope, Metadata, Singleton, Result>,
    ): Command<Scope, Prettify<Omit<Metadata, 'handler'> & {
        handler: YabaiActionHandler<Scope, Metadata, Singleton, Result>
    }>, Singleton, Visibility, Global, Macros>
    action<Result, Text extends string>(
        handler: Text | YabaiActionHandler<Scope, Metadata, Singleton, Result>,
    ): Command<Scope, Prettify<Omit<Metadata, 'handler'> & {
        handler: YabaiActionHandler<Scope, Metadata, Singleton, Result | Promise<Text>>
    }>, Singleton, Visibility, Global, Macros>
    action(handler: string | YabaiCommandHandler<Scope, Metadata, Singleton>): any {
        if (typeof handler === 'string') {
            this.handler.push(constantAction(handler))
        } else {
            this.handler.push(handler)
        }
        return this
    }

    /** Explicitly request group metadata, or opt a pure action into the basic context contract. */
    requires(...requirements: ContextRequirement[]): this {
        if (requirements.some(value => value !== 'basic' && value !== 'groupMetadata')) throw new TypeError('Invalid context requirement')
        if (requirements.includes('groupMetadata')) this.#contextRequirement = 'groupMetadata'
        else if (requirements.includes('basic') && this.#contextRequirement !== 'groupMetadata') this.#contextRequirement = 'basic'
        return this
    }

    /** Resolve against live declarations, including public handler mutations and ancestor policies. */
    getContextRequirements(): ContextRequirementInfo { return this.#resolveContextRequirements() }

    #resolveContextRequirements(): ContextRequirementInfo {
        if (this.#contextRequirement === 'groupMetadata') return Object.freeze({ requirement: 'groupMetadata', reason: 'explicit' })
        for (let current: AnyCommand | undefined = this.parent; current; current = current.parent) {
            if (current.#contextRequirement === 'groupMetadata') return Object.freeze({ requirement: 'groupMetadata', reason: 'inherited' })
            if (current.earlyGuards.length || current.ratePolicies.length || current.#concurrencyPolicies.some(policy => policy.scope !== 'global')) return Object.freeze({ requirement: 'groupMetadata', reason: 'lifecycle' })
        }
        if (this.earlyGuards.length || this.resolvedGuards.length || this.ratePolicies.length || this.#concurrencyPolicies.some(policy => policy.scope !== 'global') || this.finalizers.length || this.#wrappers.length ||
            this.#metadata.arguments.size || this.#metadata.options.size || Object.values(this.event).some(hooks => hooks?.length)) {
            return Object.freeze({ requirement: 'groupMetadata', reason: 'lifecycle' })
        }
        if (this.#contextRequirement === 'basic') return Object.freeze({ requirement: 'basic', reason: 'explicit' })
        return this.handler.length && this.handler.every(isContextFreeAction)
            ? Object.freeze({ requirement: 'basic', reason: 'constant' })
            : Object.freeze({ requirement: 'groupMetadata', reason: 'unknown' })
    }

    /** Wrap each local action, after all guards, validation and admission. First registered is outermost. */
    wrap(wrapper: ActionWrapper<YabaiContext<Scope, Metadata, Singleton>>): this {
        if (typeof wrapper !== 'function') throw new TypeError('Action wrapper must be a function')
        this.#wrappers.push(wrapper)
        this.#executionRevision++
        return this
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
            models: Singleton['models']
            subcommands: Singleton['subcommands']
        }, Visibility, Global, Macros
    > {
        this.assertScopeOpen()
        assertContextKey(name)
        assertNewKeys(this.singleton.decorator, [name], 'decorator')
        this.singleton.decorator[name] = value
        return this as any
    }


    state<const Name extends string, Value>(
        name: NewFieldName<Name, keyof Singleton['store'] | keyof Object | '__proto__' | 'prototype' | 'constructor'>,
        value: Value,
    ): Command<Scope, Metadata, Prettify<Omit<Singleton, 'store'> & { store: Singleton['store'] & Record<Name, Value> }>, Visibility, Global, Macros> {
        this.assertScopeOpen()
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
            models: Singleton['models']
            subcommands: Singleton['subcommands']
        }, Visibility, Global, Macros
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

    /** Register reusable declarations without applying them. */
    macro<const D extends Record<string, MacroFactory<Scope, Metadata, Singleton, Macros>>>(
        definitions: D & Record<Extract<keyof D, keyof Macros>, never> & MacroDefinitionCheck<D, Macros, MacroExpansion<Scope, Metadata, Singleton, Macros>>,
    ): Command<Scope, Metadata, Singleton, Visibility, Global, Macros & D> {
        if (this.#configuring || this.#mounting || this.subcommands.size) throw new MacroError('INVALID_MACRO', 'Register macros before configuring or mounting children')
        this.#macros = mergeMacroDefinitions(this.#macros, macroEntries(definitions, 'macro definitions') as [string, RuntimeMacro][])
        return this as any
    }

    /** Introspection exposes names, not potentially sensitive configuration values. */
    getMacroNames(): readonly string[] { return Object.freeze([...this.#macros.keys()]) }
    getAppliedMacroNames(): readonly string[] { return Object.freeze([...this.#appliedMacros.keys()]) }

    /** Expand selected macros into an isolated extension, then commit once. */
    configure<const C extends MacroConfig<Macros>>(
        config: C,
        ...check: ConfigurationCheck<Singleton, Macros, C>
    ): Command<Scope, ConfiguredMetadata<Metadata, Macros, C>, ConfiguredSingleton<Singleton, Macros, C>, Visibility, Global, Macros> {
        if (this.#configuring || this.#mounting || this.subcommands.size) throw new MacroError('INVALID_MACRO', 'Configure macros before mounting children')
        this.#configuring = true
        try {
            const draft = new Command<Scope>({ scope: this.meta.scope }) as AnyCommand
            const next = expandMacros(this.#macros, this.#appliedMacros, config, (_name, effects) => {
                for (const [key, value] of effects) {
                    if (value === undefined) continue
                    switch (key) {
                        case 'decorator':
                        case 'state':
                            for (const [field, data] of macroEntries(value, key)) {
                                if (key === 'decorator') draft.decorate(field as never, data)
                                else draft.state(field as never, data)
                            }
                            break
                        case 'arguments':
                        case 'options':
                            draft[key](Object.fromEntries(resolveModelEntries(this.#models, Object.fromEntries(macroEntries(value, key)))) as never)
                            break
                        case 'category':
                            if (typeof value !== 'string') throw new MacroError('INVALID_MACRO', 'Macro category must be a string')
                            draft.category(value)
                            break
                        case 'tags':
                            if (!Array.isArray(value) || !value.every(tag => typeof tag === 'string')) throw new MacroError('INVALID_MACRO', 'Macro tags must be strings')
                            draft.tags(...value)
                            break
                        case 'requires':
                            if (value !== 'groupMetadata') throw new MacroError('INVALID_MACRO', 'Macro requirements may only request groupMetadata')
                            draft.requires(value)
                            break
                        case 'concurrency': draft.concurrency(value as ConcurrencyOptions); break
                        case 'timeout': draft.timeout(value as number); break
                        case 'rateLimit': draft.rateLimit(value as RateLimitOptions); break
                        case 'cooldown': draft.cooldown(value as CooldownOptions); break
                        case 'derive':
                        case 'resolve':
                        case 'guard':
                        case 'authorize':
                        case 'onBeforeAction':
                        case 'onAfterAction':
                        case 'onError':
                        case 'onFinally':
                            if (typeof value !== 'function') throw new MacroError('INVALID_MACRO', `Macro ${key} must be a function`)
                            // The public builder owns lifecycle priority, validation and security semantics.
                            ;(draft[key] as (fn: Function) => unknown)(value)
                            break
                        default: throw new MacroError('INVALID_MACRO', `Unsupported macro effect: ${key}`)
                    }
                }
            })
            if (next.size !== this.#appliedMacros.size) {
                ;(Command.prototype.use as unknown as (this: AnyCommand, extension: AnyCommand) => void).call(this, draft)
                this.#appliedMacros = next
            }
            return this as any
        } finally { this.#configuring = false }
    }

    use<NewCommand extends AnyCommand>(
        cmd: NewCommand,
        ...check: [...CompositionCheck<Singleton, NewCommand['~Singleton'], Scope, NewCommand['~Scope']>, ...MacroCompositionCheck<Macros, NewCommand['~Macros']>]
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
            models: Singleton['models'] & NewCommand['~Singleton']['models']
            subcommands: Prettify<
                Singleton['subcommands'] & NewCommand['~Singleton']['subcommands']
            >
        }, Visibility, Global, Macros & NewCommand['~Macros']
    > {
        if (this.#applicationMacros && cmd.event.hears?.length) throw new TypeError('Hears hooks are standalone-only in composed applications')
        if (this.meta.scope !== 'all' && cmd.meta.scope !== 'all' && this.meta.scope !== cmd.meta.scope) {
            throw new Error('Cannot compose commands with incompatible scopes')
        }
        if ((cmd as AnyCommand) === this) throw new TypeError('Cannot compose a command with itself')
        // Copying mounted instances would retain the source parent and bypass receiver policies.
        if (cmd.parent || cmd.subcommands.size) throw new ExecutionError('INVALID_POLICY', 'Compose only unmounted leaf extensions')
        if ((this.subcommands.size || this.#mounting) && cmd.resolvedGuards.length) throw new ExecutionError('INVALID_POLICY', 'Resolved authorization requires a leaf command')
        this.assertScopeOpen()
        const models = mergeModels(this.#models, cmd.#models)
        const macros = mergeMacroDefinitions(this.#macros, cmd.#macros)
        const applied = new Map(this.#appliedMacros)
        for (const [name, entry] of cmd.#appliedMacros) {
            if (applied.has(name)) throw new MacroError('MACRO_CONFLICT', `Already applied macro in composition: ${name}`)
            applied.set(name, entry)
        }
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
        if (cmd.#contextRequirement === 'groupMetadata') this.#contextRequirement = 'groupMetadata'
        this.#wrappers.push(...cmd.#wrappers as unknown as ActionWrapper<YabaiContext<Scope, Metadata, Singleton>>[])
        this.earlyGuards.push(...cmd.earlyGuards)
        this.resolvedGuards.push(...cmd.resolvedGuards)
        this.ratePolicies.push(...cmd.ratePolicies)
        this.#concurrencyPolicies.push(...cmd.#concurrencyPolicies)
        if (cmd.#timeout !== undefined) this.#timeout = Math.min(this.#timeout ?? Infinity, cmd.#timeout)
        this.finalizers.push(...cmd.finalizers)
        this.markAllHooksDirty()
        // Keep the receiving store object stable; values are shared by reference, not deep-merged.
        Object.assign(this.singleton.decorator, cmd.singleton.decorator)
        Object.assign(this.singleton.store, cmd.singleton.store)
        this.#models = models
        this.#macros = macros
        this.#appliedMacros = applied
        return this as any
    }

    merge<NewCommand extends AnyCommand>(
        cmd: NewCommand,
        ...check: [...CompositionCheck<Singleton, NewCommand['~Singleton'], Scope, NewCommand['~Scope']>, ...MacroCompositionCheck<Macros, NewCommand['~Macros']>]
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
            models: Singleton['models'] & NewCommand['~Singleton']['models']
            subcommands: Prettify<
                Singleton['subcommands'] & NewCommand['~Singleton']['subcommands']
            >
        }, Visibility, Global, Macros & NewCommand['~Macros']
    > {
        this.use(cmd, ...check)
        this.handler.push(...cmd.handler)
        return this as any
    }

    /** Set visibility before mounting. Local is the default; global is tree-wide, not application-wide. */
    as<const V extends LifecycleVisibility>(visibility: V): Command<Scope, Metadata, Singleton, V, Global, Macros> {
        if (visibility !== 'local' && visibility !== 'scoped' && visibility !== 'global') throw new TypeError('Invalid lifecycle visibility')
        if (this.subcommands.size || this.#mounting) throw new TypeError('Set lifecycle visibility before mounting children')
        this.#visibility = visibility
        return this as any
    }

    get visibility(): Visibility { return this.#visibility as Visibility }

    private assertScopeOpen(): void {
        if (this.#visibility !== 'local' && (this.subcommands.size || this.#mounting)) {
            throw new TypeError('Declare exported context and lifecycle before mounting children')
        }
    }

    private scopeSnapshot(): ScopeSnapshot {
        return {
            decorator: { ...this.singleton.decorator },
            store: this.singleton.store,
            stateKeys: Object.keys(this.singleton.store),
            models: this.#models,
            options: new Map(this.meta.options),
            arguments: new Map(this.meta.arguments),
            parserPolicy: this.meta.parserPolicy ? normalizeParserPolicy(this.meta.parserPolicy) : undefined,
            hooks: {
                beforeHandle: [...(this.event.beforeHandle ?? [])],
                afterHandle: [...(this.event.afterHandle ?? [])],
                error: [...(this.event.error ?? [])],
            },
            resolvedGuards: [...this.resolvedGuards] as Guard<AnyYabaiContext>[],
            finalizers: [...this.finalizers] as unknown as ScopeSnapshot['finalizers'],
        }
    }

    private applyScopeSnapshot(snapshot: ScopeSnapshot): void {
        Object.assign(this.singleton.decorator, snapshot.decorator)
        bindState(this.singleton.store, snapshot.store, snapshot.stateKeys)
        this.#models = snapshot.models
        this.meta.options = new Map(snapshot.options)
        this.meta.arguments = new Map(snapshot.arguments)
        this.meta.parserPolicy = snapshot.parserPolicy
        this.event = mergeHooks(this.event, snapshot.hooks)
        this.resolvedGuards.push(...snapshot.resolvedGuards as unknown as Guard<YabaiContext<Scope, Metadata, Singleton>>[])
        this.finalizers.push(...snapshot.finalizers as unknown as typeof this.finalizers)
        this.markAllHooksDirty()
    }

    /** @internal Application declarations are a global, non-routable parent. */
    assertApplicationExtension(): void {
        if (this.meta.scope !== 'all' || this.meta.name || this.meta.pattern || this.parent ||
            this.#visibility !== 'global' || this.#wrappers.length || this.handler.length || this.subcommands.size || this.event.hears?.length) {
            throw new TypeError('Application extensions must retain an unnamed global builder without actions, hears hooks or children')
        }
    }

    /** @internal Mount a top-level application command with the application's macro registry. */
    mountApplication(configure: (child: AnyCommand) => AnyCommand): AnyCommand {
        let child!: AnyCommand
        // mount() already handles scope inheritance, shared state, rollback and sealing.
        ;(this.mount as unknown as (callback: (seed: AnyCommand) => AnyCommand) => unknown)(seed => {
            // Both registries are copy-on-write; children can share the sealed root snapshots.
            seed.#applicationMacros = this.#macros
            seed.#globalApplicationApplied = this.#appliedMacros
            seed.#macros = this.#macros
            seed.#appliedMacros = this.#appliedMacros
            child = configure(seed)
            return child
        })
        return child
    }

    mount<SubCommand extends AnyCommand>(
        input: MountInput<Scope, Singleton, Visibility, Global, SubCommand> & ScopeAssignable<Scope, SubCommand['~Scope']>,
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
            models: Singleton['models']
            subcommands: Singleton['subcommands'] & {
                [K in SubCommand['~Metadata']['name']]: SubCommand
            }
        }, Visibility, Global, Macros
    > {
        if (this.#mounting) throw new TypeError('Cannot mount reentrantly on the same parent')
        const inherited = this.#visibility === 'local' ? this.#globalSnapshot : this.scopeSnapshot()
        const global = this.#visibility === 'global' ? inherited : this.#globalSnapshot
        const ownAuthorization = this.resolvedGuards.some(guard => !this.#globalSnapshot?.resolvedGuards.includes(guard as Guard<AnyYabaiContext>))
        if (ownAuthorization && this.#visibility !== 'global') throw new ExecutionError('INVALID_POLICY', 'Resolved authorization requires a leaf command or global visibility')
        if (typeof input !== 'function' && inherited) throw new TypeError('Scoped commands must be mounted with a builder callback')
        let seed: AnyCommand | undefined
        try {
            let result: AnyCommand
            if (typeof input === 'function') {
                seed = new Command<Scope>({ scope: this.meta.scope }) as AnyCommand
                if (inherited) seed.applyScopeSnapshot(inherited)
                seed.#globalSnapshot = global
                if (this.#applicationMacros) {
                    const exported = this.#visibility === 'local' ? this.#globalApplicationApplied :
                        new Map([...this.#appliedMacros].filter(([name, record]) => this.#applicationMacros!.get(name) === record.factory))
                    seed.#applicationMacros = this.#applicationMacros
                    seed.#globalApplicationApplied = this.#visibility === 'global' ? exported : this.#globalApplicationApplied
                    seed.#macros = this.#applicationMacros
                    seed.#appliedMacros = exported ?? new Map()
                }
                seed.parent = this
                seed.#mountState = 'pending'
                this.#mounting = true
                result = (input as (child: AnyCommand) => AnyCommand)(seed)
                if (result !== seed) throw new TypeError('Mount callback must return its supplied command builder')
            } else {
                result = input as AnyCommand
                if (!(result instanceof Command)) throw new TypeError('Expected a Command instance')
                if (result.#mountState === 'pending' || result.#mountState === 'failed') throw new TypeError('Cannot mount an incomplete builder')
            }
            for (let current: AnyCommand | undefined = this; current; current = current.parent) {
                if (current === result) throw new Error('Cannot mount a command onto itself or its descendant')
            }
            if (result.parent && result.parent !== this) throw new Error('Subcommand already has a parent')
            if (!result.handler?.length && !result.subcommands.size) throw new Error('Subcommand must have a handler or children')
            if (!result.meta.name) throw new Error('Subcommand must have a name')
            assertScopeNarrowing(this.meta.scope, result.meta.scope)
            if (this.subcommands.has(result.meta.name)) throw new TypeError(`Duplicate subcommand: ${result.meta.name}`)
            result.parent = this
            result.#mountState = 'attached'
            this.subcommands.set(result.meta.name, result)
            this._subcommandsCache = null
        } catch (error) {
            // A callback can leak its builder. It must not execute if registration failed.
            if (seed) seed.#mountState = 'failed'
            throw error
        } finally { this.#mounting = false }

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
        yabai: Yabai<any, any>,
        message: AnyYabaiMessage,
        conn: RuntimeConnection,
        prefix: MaybeArray<string>,
    ): Promise<YabaiCommandMatchResult | void> {
        if (typeof yabai.isCommandAllowed === 'function' && !yabai.isCommandAllowed(this)) return
        if (!this.acceptsScope(message.kind)) return

        // Hears hooks can consume the message before command matching
        const hears = this.getHooks('hears')
        if (hears?.length) {
            const hydration = prepareGroupContext(message)
            if (hydration) await hydration
        }
        if (await (hears?.length ? traceSpan('hears', () => processHearsHooks(message, hears)) : processHearsHooks(message, hears))) return

        const match = traceSpan('match', () => {
            const result = this.matchCommand(message, prefix)
            if (!result) traceStatus('skipped')
            return result
        })
        if (!match) return

        const target: AnyCommand = match.subcommand ?? this
        if (!target.acceptsScope(message.kind)) return
        if (!target.handler.length && target.subcommands.size) return
        const context = traceSpan('context', () => this.buildContext(yabai, message, match, conn))
        await this.runCommand(target, context as AnyYabaiContext)

        return match
    }

    private acceptsScope(kind: AnyYabaiMessage['kind']): boolean {
        for (let current: AnyCommand | undefined = this; current; current = current.parent) {
            if (current.#mountState === 'pending' || current.#mountState === 'failed') return false
            if (current.meta.scope !== 'all' && current.meta.scope !== kind) return false
        }
        return true
    }

    public async runCommand(target: AnyCommand, context: AnyYabaiContext): Promise<void> {
        if (typeof context.yabai?.isCommandAllowed === 'function' && !context.yabai.isCommandAllowed(target)) return
        if (!target.acceptsScope(context.kind)) return
        if (!target.handler.length && target.subcommands.size) return
        try {
            if (hasActiveTrace()) await traceSpan('command', () => this.executeTarget(target, context), target.meta.name)
            else await this.executeTarget(target, context)
        } finally {
            finishConversation(context)
        }
    }

    private async executeTarget(target: AnyCommand, context: AnyYabaiContext): Promise<void> {
        if (hasDeferredGroupContext(context) && (target.constructor !== Command || target.#resolveContextRequirements().requirement === 'groupMetadata')) {
            await prepareGroupContext(context)
            if (typeof context.yabai?.isCommandAllowed === 'function' && !context.yabai.isCommandAllowed(target)) { traceStatus('skipped'); return }
            if (!target.acceptsScope(context.kind)) { traceStatus('skipped'); return }
        }
        const policies: ConcurrencyPolicy[] = []
        let timeout: number | undefined
        for (let current: AnyCommand | undefined = target; current; current = current.parent) {
            policies.push(...current.#concurrencyPolicies)
            if (current.#timeout !== undefined) timeout = Math.min(timeout ?? Infinity, current.#timeout)
        }
        const existing = getScheduler(context.yabai)
        if (policies.length || timeout !== undefined || existing?.enabled || hasScheduledAncestor(context.yabai)) {
            await ensureScheduler(context.yabai).run(context, policies, timeout, async () => {
                // Recheck ownership/scope after a queued wait; no admission grants authorization.
                if ((typeof context.yabai?.isCommandAllowed === 'function' && !context.yabai.isCommandAllowed(target)) || !target.acceptsScope(context.kind)) { traceStatus('skipped'); return }
                await this.executeAdmitted(target, context)
            })
        } else if (context.yabai?.applicationPhase === 'standalone') {
            await conversations(context.yabai).runStandalone(() => this.executeAdmitted(target, context))
        } else await this.executeAdmitted(target, context)
    }

    private async executeAdmitted(target: AnyCommand, context: AnyYabaiContext): Promise<void> {
        if (context.yabai?.executionMode === 'compiled') {
            traceDetail('compiled')
            await target.executionPlan().execute(context)
        } else {
            traceDetail('dynamic')
            await executeCommand(target, context, target.executionAccess())
        }
    }

    private executionAccess(): ExecutionAccess {
        const ancestors: AnyCommand[] = []
        for (let current: AnyCommand | undefined = this; current; current = current.parent) ancestors.unshift(current)
        return {
            getHooks: event => this.getHooks(event),
            respond: (ctx, result) => isCancelled(ctx) ? Promise.resolve() : traceSpan('response', () => this.maybeResponse(ctx, result)),
            wrappers: [...this.#wrappers] as unknown as ExecutionAccess['wrappers'],
            earlyGuards: [...new Set(ancestors.flatMap(command => command.earlyGuards))],
            resolvedGuards: [...this.resolvedGuards] as unknown as ExecutionAccess['resolvedGuards'],
            policies: ancestors.flatMap(command => command.ratePolicies),
            finalizers: [...this.finalizers] as unknown as ExecutionAccess['finalizers'],
        }
    }

    private executionPlan(): ExecutionPlan {
        return hasActiveTrace() ? traceSpan('compiler', () => this.resolveExecutionPlan()) : this.resolveExecutionPlan()
    }

    private resolveExecutionPlan(): ExecutionPlan {
        const cached = this.#compiled
        if (cached && cached.handlers.length === this.handler.length) {
            let valid = true
            for (let i = 0; i < this.handler.length; i++) {
                if (cached.handlers[i] !== this.handler[i]) { valid = false; break }
            }
            let i = 0
            for (let current: AnyCommand | undefined = this; valid && current; current = current.parent, i++) {
                const dep = cached.dependencies[i]
                if (!dep || dep[0] !== current || dep[1] !== current.#executionRevision) valid = false
            }
            if (valid && i === cached.dependencies.length) { traceDetail('hit'); return cached.plan }
        }
        traceDetail('miss')
        const dependencies: [AnyCommand, number][] = []
        for (let current: AnyCommand | undefined = this; current; current = current.parent) dependencies.push([current, current.#executionRevision])
        const handlers = [...this.handler]
        const plan = compileExecution(this as unknown as AnyCommand, this.executionAccess(), ++this.#planSequence)
        this.#compiled = { dependencies, handlers, plan }
        return plan
    }

    /** Metadata only; no handlers, policy responses, model defaults or live state. */
    getManifestModels(): readonly ManifestField[] {
        return Object.freeze([...this.#models].map(([name, schema]) => Object.freeze({ name, schema: describeSchemaTree(schema) })))
    }

    /** @internal Used by the manifest builder, without warming or invalidating execution plans. */
    getManifestDeclaration(path: readonly string[], globalPrefix: MaybeArray<string>, inheritedPrefixes?: readonly string[], rootRouting?: ManifestCommand['routing']): ManifestCommand {
        const meta = this.#metadata
        const ancestors: AnyCommand[] = []
        const seen = new Set<AnyCommand>()
        for (let current: AnyCommand | undefined = this as unknown as AnyCommand; current; current = current.parent) {
            if (seen.has(current) || seen.size >= 64) throw new RangeError('Invalid command ancestry')
            seen.add(current); ancestors.unshift(current)
        }
        const guards = new Set(ancestors.flatMap(command => command.earlyGuards)).size
        const rateLimits = [...new Set(ancestors.flatMap(command => command.ratePolicies))].map(({ duration, limit, scope, maxKeys }) => Object.freeze({ duration, limit, scope, maxKeys }))
        const concurrency = [...new Set(ancestors.flatMap(command => command.#concurrencyPolicies))].map(({ limit, scope, strategy, maxQueue }) => Object.freeze({ limit, scope, strategy, maxQueue }))
        const timeout = Math.min(Infinity, ...ancestors.map(command => command.#timeout ?? Infinity))
        const stages: ExecutionStage[] = []
        if (guards) stages.push('guard')
        const before = [...(this.event.beforeHandle ?? [])].sort((a, b) => a.priority - b.priority)
        for (const hook of before) if (hook.priority < PRIORITY.BEFORE_ACTION) stages.push(hook.subType === 'arguments' || hook.subType === 'options' ? 'validation' : hook.subType === 'resolve' ? 'resolve' : hook.priority === PRIORITY.DERIVE ? 'derive' : 'prepare')
        if (this.resolvedGuards.length) stages.push('authorize')
        if (rateLimits.length) stages.push('rateLimit')
        for (const hook of before) if (hook.priority >= PRIORITY.BEFORE_ACTION) stages.push('beforeAction')
        stages.push('action')
        if (this.event.afterHandle?.length) stages.push('afterAction')
        const fields = (map: ReadonlyMap<string, Option>) => Object.freeze([...map].map(([name, schema]) => {
            if (typeof name !== 'string') throw new TypeError('Invalid manifest field name')
            return Object.freeze({ name, schema: describeSchemaTree(schema) })
        }))
        const custom = Object.getPrototypeOf(this) !== Command.prototype || this.handle !== Command.prototype.handle || this.runCommand !== Command.prototype.runCommand
        const routing = custom ? 'custom' : rootRouting ?? (!meta.pattern ? 'none' : this.#externalMetadata || this.#exactNames === null ? 'pattern' : 'literal')
        const prefixes = inheritedPrefixes ?? (meta.prefix === false ? [''] : sortPrefixesDesc(normalizePrefixes(meta.prefix === EMPTY_STRING ? globalPrefix : meta.prefix)))
        const strings = (items: Iterable<string>) => Object.freeze([...items].filter(x => typeof x === 'string'))
        if (!['all', 'group', 'private'].includes(meta.scope)) throw new TypeError('Invalid manifest command scope')
        const permissions = [...new Set(ancestors.flatMap(command => [...command.#metadata.permissions]))]
        if (permissions.some(p => !['all', 'owner', 'admin', 'superadmin'].includes(p))) throw new TypeError('Invalid manifest permissions')
        const routePath = path.length === 1 && routing === 'literal' && this.#exactNames?.[0] ? [this.#exactNames[0]] : path
        return Object.freeze({
            path: strings(routePath), name: typeof meta.name === 'string' ? meta.name : '', description: typeof meta.description === 'string' ? meta.description : '', category: typeof meta.category === 'string' ? meta.category : '',
            tags: strings(meta.tags), usage: strings(meta.usage), aliases: strings(meta.aliases), prefixes: strings(prefixes), scope: meta.scope, visibility: this.#visibility, hidden: ancestors.some(command => command.#hidden),
            permissions: Object.freeze(permissions), routing,
            arguments: fields(meta.arguments), options: fields(meta.options), models: this.getManifestModels(), macros: this.getMacroNames(), appliedMacros: this.getAppliedMacroNames(),
            parser: Object.freeze({ duplicateScalars: meta.parserPolicy?.duplicateScalars === 'error' ? 'error' : 'last', arrayValues: meta.parserPolicy?.arrayValues === 'single' ? 'single' : 'greedy', rejectExtraArguments: meta.parserPolicy?.rejectExtraArguments === true }),
            context: this.#resolveContextRequirements(),
            execution: Object.freeze({ stages: Object.freeze(stages), handlers: this.handler.length, guards, authorizers: this.resolvedGuards.length, finalizers: this.finalizers.length, errorHooks: this.event.error?.length ?? 0, wrappers: this.#wrappers.length, hears: ancestors.reduce((sum, command) => sum + (command.event.hears?.length ?? 0), 0) }),
            policies: Object.freeze({ rateLimits: Object.freeze(rateLimits), concurrency: Object.freeze(concurrency), ...(Number.isFinite(timeout) ? { timeoutMs: timeout } : {}) }),
        })
    }

    /** Prepare or refresh a plan, returning metadata only (not a callable policy bypass). */
    getExecutionPlanInfo(): ExecutionPlanInfo { return this.executionPlan().info }

    protected buildContext(
        yabai: Yabai<any, any>,
        msg: AnyYabaiMessage,
        cmdMatch: YabaiCommandMatchResult,
        conn: RuntimeConnection,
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
        if (event === 'hears' && this.#applicationMacros) throw new TypeError('Hears hooks are standalone-only in composed applications')
        if (event !== 'hears') this.assertScopeOpen()
        const store = (this.event[event] ??= [] as any)
        store.push(...(containers as any))
        this._dirtyHooks.add(event)
        this.#executionRevision++
        if (event === 'hears' && containers.length) this.routingChanged()
    }

    private createRedirectFunction(
        yabai: Yabai<any, any>,
        msg: AnyYabaiMessage,
        cmdMatch: YabaiCommandMatchResult,
        conn: RuntimeConnection,
        path: readonly AnyCommand[],
    ): YabaiContextRedirect {
        return createRedirectFunction(yabai, msg, cmdMatch, conn, path, {
            acceptsScope: (command, kind) => command.acceptsScope(kind),
            prepare: (command, message) => command.constructor !== Command || command.runCommand !== Command.prototype.runCommand ? prepareGroupContext(message) : undefined,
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
        this.#executionRevision++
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

/** Builder seed for an explicitly mounted child, with only exported fields. */
export type ChildCommand<S extends YabaiCommandScope, T extends SingletonBase, V extends LifecycleVisibility, G extends SingletonBase | undefined> =
    Command<S, Command<S>['~Metadata'], ChildSingleton<T, V, G>, 'local', ChildGlobal<T, V, G>, InheritedApplicationMacros<G>>

type MountInput<S extends YabaiCommandScope, T extends SingletonBase, V extends LifecycleVisibility, G extends SingletonBase | undefined, C extends AnyCommand> =
    ((child: ChildCommand<S, T, V, G>) => C) | (V extends 'local' ? G extends undefined ? C : never : never)
