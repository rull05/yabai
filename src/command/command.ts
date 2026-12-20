import { AnyMessageContent, WASocket } from 'baileys'

import { EMPTY_STRING, Yabai, validateOption, ValidationError } from '../index.js'
import type {
    AnyCommand,
    AnyYabaiContext,
    AnyYabaiMessage,
    CommandConfig,
    CommandMetadata,
    HookContainer,
    HookStore,
    InferOptions,
    YabaiCommandHandler,
    YabaiCommandHears,
    YabaiCommandMatchResult,
    YabaiCommandOnError,
    YabaiCommandPermissions,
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
    isYabaiOption,
    isPlainObject,
    isPromise,
    mergeDeep,
    mergeHooks,
    mergeMeta,
    mergePattern,
    normalizeArray,
} from '../utils/index.js'

import { parseFlags } from '../utils/flags.js'

import { createHookContainers, mergeHookResult, SUB_HOOK_EVENTS } from './hooks.js'
import { buildPrefixCacheKey, matchCommandHead, NO_PREFIX_LIST, normalizePrefixes, sortPrefixesDesc } from './prefix.js'
import { invalidateRouting } from './routing-state.js'
import type { RoutingInfo } from './routing-state.js'
import type { PrefixCache } from './prefix.js'
import { isResponse } from './response.js'

const WHITESPACE_RE = /\s+/
const parsedFlags = new WeakMap<object, ReturnType<typeof parseFlags>>()


const PRIORITY = {
    DERIVE: 1,
    OPTIONS: 2,
    ARGUMENTS: 3,
    RESOLVE: 4,
    BEFORE_ACTION: 5,
} as const

interface RuntimeMetadata<Scope extends YabaiCommandScope> {
    prefix: MaybeArray<string> | false
    pattern: RegExp | undefined
    name: string
    description: string
    category: string
    tags: Set<string>
    aliases: Set<string>
    scope: Scope
    scopeHint?: string
    usage: Set<string>
    permissions: Set<YabaiCommandPermissions>
    options: Map<string, Option<any>>
    arguments: Map<string, Option<any>>
}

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
    protected singleton = { decorator: {}, store: {}, resolve: {}, options: {}, arguments: {}, subcommands: {} } as SingletonBase
    handler: YabaiCommandHandler<Scope, Metadata, Singleton>[] = []

    private event: Partial<HookStore> = {}
    private subcommands = new Map<string, AnyCommand>()
    private parent?: AnyCommand

    // ---------------------------------------------------------------------------
    // Caches
    // ---------------------------------------------------------------------------
    private _localPrefixCache: PrefixCache | null = null
    private _globalPrefixCache: PrefixCache | null = null
    private _displayCache: string | null = null
    private _subcommandsCache: Singleton['subcommands'] | null = null
    private _dirtyHooks = new Set<keyof HookStore>()

    constructor(config: Partial<CommandConfig<Scope>> = {}) {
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


    get store(): Record<string, unknown> {
        return (this.singleton as any).store ??= {}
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

    scope<S extends YabaiCommandScope>(scope: S, hint?: string): Command<S, Metadata, Singleton> {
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

    onBeforeAction<Fn extends YabaiCommandHandler<Scope, Metadata, Singleton>>(
        fn: Fn,
        priority = PRIORITY.BEFORE_ACTION,
    ): Command<Scope, Metadata, Singleton> {
        this.pushHooks('beforeHandle', createHookContainers(fn, undefined, priority))
        return this as any
    }

    onAfterAction<Fn extends YabaiCommandHandler<Scope, Metadata, Singleton>>(
        fn: Fn,
    ): Command<Scope, Metadata, Singleton> {
        this.pushHooks('afterHandle', createHookContainers(fn))
        return this as any
    }

    onError<Fn extends YabaiCommandOnError<Scope, Error>>(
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

    resolve<
        const Resolver extends YabaiCommandHandler<
            Scope,
            Metadata,
            Singleton,
            Record<string, unknown>
        >,
    >(
        resolver: Resolver,
    ): Command<
        Scope,
        Metadata,
        {
            decorator: Singleton['decorator']
            resolve: Singleton['resolve'] & Awaited<ReturnType<Resolver>>
            options: Singleton['options']
            arguments: Singleton['arguments']
            subcommands: Singleton['subcommands']
        }
    > {
        this.pushHooks('beforeHandle', createHookContainers(resolver, 'resolve', PRIORITY.RESOLVE))
        return this as any
    }

    arguments<
        const Name extends string,
        const Opt extends Option<any>,
        const Arguments extends Record<Name, Opt | { parse(data: unknown): any }>,
    >(
        args: Arguments,
    ): Command<
        Scope,
        Metadata,
        {
            resolve: Singleton['resolve']
            decorator: Singleton['decorator']
            options: Singleton['options']
            arguments: Prettify<Singleton['arguments'] & InferOptions<Scope, Arguments>>
            subcommands: Singleton['subcommands']
        }
    > {
        const entries = Object.entries(args) as [string, Option<any>][]
        if (entries.length === 0) return this as any

        entries.forEach(([name, option]) => this.meta.arguments.set(name, option))

        const handler = (ctx: YabaiContext<Scope, Metadata, Singleton>) => {
            const data: Record<string, unknown> = {}
            const positions = Array.from(ctx.command.meta.arguments.keys())

            for (let i = 0; i < entries.length; i++) {
                const [name, option] = entries[i]
                const position = positions.indexOf(name)
                const rawValue = ctx.args[position]

                if (isYabaiOption(option)) {
                    const validated = validateOption(option as any, rawValue, ctx as any, {
                        args: { position, value: rawValue },
                    })
                    if (validated.errors.length > 0) {
                        throw new ValidationError(validated.errors.map((e: any) => e.message).join('\n'))
                    }
                    if (validated.value !== undefined) data[name] = validated.value
                    // @ts-ignore
                } else if (option && typeof (option as any).parse === 'function') {
                    //  @ts-ignore
                    data[name] = option.parse(rawValue)
                }
            }
            return { args: data }
        }

        this.pushHooks('beforeHandle', createHookContainers(handler, 'arguments', PRIORITY.ARGUMENTS))
        return this as any
    }

    options<
        const Name extends string,
        const Opt extends Option<YabaiContext<Scope>>,
        const Flags extends Record<Name, Opt>,
    >(
        options: Flags,
    ): Command<
        Scope,
        Metadata,
        {
            resolve: Singleton['resolve']
            decorator: Singleton['decorator']
            options: Singleton['options'] & InferOptions<Scope, Flags>
            arguments: Singleton['arguments']
            subcommands: Singleton['subcommands']
        }
    > {
        const entries = Object.entries(options) as [string, Option<any>][]
        entries.forEach(([name, flag]) => this.meta.options.set(name, flag))

        const handler = (ctx: YabaiContext<Scope, Metadata, Singleton>) => {
            let parsed = parsedFlags.get(ctx)
            if (!parsed) {
                parsed = parseFlags(ctx.query, Object.fromEntries(ctx.command.meta.options))
                parsedFlags.set(ctx, parsed)
            }
            const { flags, rest, errors } = parsed
            if (errors.length > 0) {
                throw new Error(`Flag parsing errors:\n${errors.join('\n')}`)
            }

            const validatedFlags: Record<string, unknown> = {}

            for (const [name, flag] of entries) {
                if (flags[name] !== undefined) {
                    if (isYabaiOption(flag)) {
                        const raw = flags[name]
                        const validated = validateOption(flag as any, raw, ctx as any, {
                            asFlags: true,
                            args: { position: -1, value: typeof raw === 'string' ? raw : undefined },
                        })
                        if (validated?.errors.length > 0) {
                            const errorMsg = validated.errors.map((e) => e.message).join(', ')
                            throw new ValidationError(`Invalid value for --${name}: ${errorMsg}`)
                        }
                        if (validated && validated.value !== undefined) {
                            validatedFlags[name] = validated.value
                        }
                    }
                } else if (flag.meta?.default !== undefined) {
                    validatedFlags[name] = flag.meta.default
                } else if (flag.meta?.required) {
                    throw new ValidationError(`Missing required flag --${name}`)
                }
            }
            // @ts-ignore
            ctx.query = rest.join(' ')
            // @ts-ignore
            ctx.args = [...rest]

            return { options: validatedFlags }
        }

        this.pushHooks('beforeHandle', createHookContainers(handler, 'options', PRIORITY.OPTIONS))
        return this as any
    }

    action<Handler extends YabaiCommandHandler<Scope, Metadata, Singleton>>(
        handler: Handler | string,
    ): Command<Scope, Prettify<Metadata & { handler: Handler }>, Singleton> {
        if (typeof handler === 'string') {
            this.handler.push(async () => handler as Awaited<ReturnType<Handler>>)
        } else {
            this.handler.push(handler)
        }
        return this as any
    }

    decorate<const Name extends string, Value>(
        name: Name,
        value: Value,
    ): Command<
        Scope,
        Metadata,
        {
            decorator: Singleton['decorator'] & { [name in Name]: Value }
            resolve: Singleton['resolve']
            options: Singleton['options']
            arguments: Singleton['arguments']
            subcommands: Singleton['subcommands']
        }
    > {
        this.singleton.decorator[name] = value
        return this as any
    }


    state<const Name extends string, Value>(
        name: Name,
        value: Value,
    ): Command<Scope, Metadata, Singleton> {
        this.store[name] = value
        return this as any
    }


    derive<
        const Fn extends (
            ctx: YabaiContext<Scope, Metadata, Singleton>,
        ) => Record<string, unknown> | Promise<Record<string, unknown>>,
    >(
        fn: Fn,
    ): Command<
        Scope,
        Metadata,
        {
            decorator: Singleton['decorator'] & Awaited<ReturnType<Fn>>
            resolve: Singleton['resolve']
            options: Singleton['options']
            arguments: Singleton['arguments']
            subcommands: Singleton['subcommands']
        }
    > {
        const handler = async (ctx: YabaiContext<Scope, Metadata, Singleton>) => {
            const result = await fn(ctx)
            if (isPlainObject(result)) Object.assign(ctx as object, result)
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
            subcommands: Prettify<
                Singleton['subcommands'] & NewCommand['~Singleton']['subcommands']
            >
        }
    > {
        if (this.meta.scope !== 'all' && cmd.meta.scope !== 'all' && this.meta.scope !== cmd.meta.scope) {
            throw new Error('Cannot compose commands with incompatible scopes')
        }
        // Keep the receiving command’s routing identity and merge extension data.
        const { name, pattern, prefix, scope, scopeHint, description, aliases, usage, permissions } = this.#metadata
        const merged = mergeMeta(this.#metadata, cmd.#metadata)
        Object.assign(merged, { name, pattern, prefix, scope: scope === 'all' ? cmd.meta.scope : scope, scopeHint, description, aliases, usage, permissions })
        if (this.#externalMetadata) this.#exactNames = null
        this.#externalMetadata = false
        this.setMetadata(merged)
        this.routingChanged()
        this._localPrefixCache = null
        this._globalPrefixCache = null
        this.invalidateDisplayCache()
        this.mergeSubcommands(cmd.subcommands)
        this.event = mergeHooks(this.event, cmd.event)
        this.markAllHooksDirty()
        this.singleton = mergeDeep(this.singleton, cmd.singleton)
        return this as any
    }

    merge<NewCommand extends AnyCommand>(
        cmd: NewCommand,
    ): Command<
        Scope extends 'all' ? NewCommand['~Scope'] : Scope,
        {
            prefix: Metadata['prefix']
            name: Metadata['name']
            pattern: Metadata['pattern']
            display: Metadata['display']
            category: Metadata['category'] & NewCommand['~Metadata']['category']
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
            subcommands: Prettify<
                Singleton['subcommands'] & NewCommand['~Singleton']['subcommands']
            >
        }
    > {
        this.use(cmd)
        this.handler.push(...cmd.handler)
        return this as any
    }

    mount<SubCommand extends AnyCommand & ScopeAssignable<Scope, SubCommand['~Scope']>>(
        input: SubCommand | ((sub: SubCommand) => SubCommand),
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
            subcommands: Singleton['subcommands'] & {
                [K in SubCommand['~Metadata']['name']]: SubCommand['~Metadata']
            }
        }
    > {
        const result = typeof input === 'function' ? input(new Command() as SubCommand) : input
        for (let current: AnyCommand | undefined = this; current; current = current.parent) {
            if (current === result) throw new Error('Cannot mount a command onto itself or its descendant')
        }
        if (result.parent && result.parent !== this) throw new Error('Subcommand already has a parent')
        if (!result.handler?.length) throw new Error('Subcommand must have a handler')
        if (!result.meta.name) throw new Error('Subcommand must have a name')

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

    getSubcommands(): Singleton['subcommands'] {
        if (this._subcommandsCache) return this._subcommandsCache

        this._subcommandsCache = Object.fromEntries(
            this.subcommands.entries(),
        ) as Singleton['subcommands']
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
        if (await this.processHearsHooks(message)) return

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
        try {
            parsedFlags.delete(context)
            if (await this.runBeforeHooks(target, context)) return
            const results = await this.runHandlers(target, context)
            await this.runAfterHooks(target, context, results)
        } catch (err) {
            await this.handleError(target, context, err)
        }
    }

    protected buildContext(
        yabai: Yabai,
        msg: AnyYabaiMessage,
        cmdMatch: YabaiCommandMatchResult,
        conn: WASocket,
    ): YabaiContext<Scope, Metadata, Singleton> {
        const target: AnyCommand = cmdMatch.subcommand ?? this

        return Object.assign(
            msg,
            cmdMatch,
            {
                conn,
                command: target,
                yabai,
                redirect: target.createRedirectFunction(yabai, msg.clone() as AnyYabaiMessage, cmdMatch, conn),
                store: target.store,
                options: {},
                subcommands: target.getSubcommands(),
            },
            target.decorator,
        ) as unknown as YabaiContext<Scope, Metadata, Singleton>
    }


    private matchCommand(
        msg: AnyYabaiMessage,
        globalPrefix: MaybeArray<string>,
    ): YabaiCommandMatchResult | null {
        const pattern = this.#metadata.pattern
        if (!pattern) return null

        const head = matchCommandHead(String(msg.text ?? ''), this.resolvePrefixes(globalPrefix))
        if (!head) return null
        const { usedPrefix, afterPrefix, commandCandidate } = head

        pattern.lastIndex = 0
        const patternMatch = pattern.exec(commandCandidate)
        if (!patternMatch) return null

        const parts = afterPrefix.trimEnd().split(WHITESPACE_RE)
        parts.shift()
        const { command: targetCommand, consumed } = this.matchSubcommands(this, parts)

        const commandPath = [commandCandidate, ...consumed].join(' ')
        const fullCommand = usedPrefix + commandPath
        // Track the actual consumed text, including repeated whitespace.
        let queryStart = 0
        for (let i = 0; i <= consumed.length; i++) {
            const token = /^\s*\S+/.exec(afterPrefix.slice(queryStart))
            queryStart += token?.[0].length ?? 0
        }

        return {
            used: {
                prefix: usedPrefix,
                command: commandPath,
                fullCommand,
                parent: {
                    prefix: usedPrefix,
                    command: commandCandidate,
                    fullCommand: usedPrefix + commandCandidate,
                },
            },
            match: patternMatch,
            args: parts,
            query: afterPrefix.slice(queryStart).trimStart(),
            subcommand: targetCommand !== this ? targetCommand : undefined,
        }
    }


    private matchSubcommands(
        cmd: AnyCommand,
        args: string[],
    ): { command: AnyCommand; consumed: string[] } {
        let current = cmd
        const consumed: string[] = []
        let i = 0

        while (i < args.length) {
            const next = current.subcommands.get(args[i]!)
            if (!next) break
            consumed.push(args[i]!)
            current = next
            i++
        }

        if (i > 0) args.splice(0, i)

        return { command: current, consumed }
    }

    // =========================================================================
    // Response Handling
    // =========================================================================

    protected async maybeResponse(ctx: YabaiContext<any, any, any>, result: unknown): Promise<void> {
        if (isPromise(result)) result = await result

        if (typeof result === 'string') {
            await ctx.reply({ text: result })
            return
        }

        if (Array.isArray(result)) {
            for (const item of result) {
                await this.maybeResponse(ctx, item)
            }
            return
        }

        if (isResponse(result)) await ctx.reply(result)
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

    private async processHearsHooks(message: AnyYabaiMessage): Promise<boolean> {
        const hooks = this.getHooks('hears')
        if (!hooks) return false

        for (const { fn } of hooks) {
            if (await fn(message)) return true
        }
        return false
    }


    private async runBeforeHooks(target: AnyCommand, context: AnyYabaiContext): Promise<boolean> {
        const hooks = target.getHooks('beforeHandle')
        if (!hooks) return false

        for (const { fn, subType } of hooks) {
            const result = await fn(context)

            if (!subType) {
                if (result) {
                    await target.maybeResponse(context, result)
                    return true
                }
                continue
            }

            if (isPlainObject(result)) {
                mergeHookResult(context, result, subType)
            }
        }
        return false
    }

    private async runHandlers(target: AnyCommand, context: AnyYabaiContext): Promise<unknown[]> {
        const handlers = target.handler
        if (!handlers?.length) {
            context.conn?.logger?.warn(
                { command: target.meta.name || '(unnamed)' },
                'command matched but has no handler',
            )
            return []
        }

        const results: unknown[] = []
        for (const handler of handlers) {
            const result = await handler(context)
            await target.maybeResponse(context, result)
            results.push(result)
        }
        return results
    }

    private async runAfterHooks(
        target: AnyCommand,
        context: AnyYabaiContext,
        results: unknown[],
    ): Promise<void> {
        const hooks = target.getHooks('afterHandle')
        if (!hooks) return

        const ctxWithResult = Object.assign(context, { result: results })
        for (const { fn } of hooks) {
            const afterResult = await fn(ctxWithResult)
            await target.maybeResponse(context, afterResult)
        }
    }

    private async handleError(
        target: AnyCommand,
        context: AnyYabaiContext,
        err: unknown,
    ): Promise<void> {
        const error = err instanceof Error ? err : new Error(String(err))
        const handlers = target.getHooks('error')

        if (handlers?.length) {
            for (const { fn } of handlers) {
                const result = await fn(context, error)
                await target.maybeResponse(context, result)
            }
        } else {
            context.conn?.logger?.error(
                { err: error, command: target.meta.name || '(unnamed)' },
                'unhandled command error',
            )
        }
    }


    private createRedirectFunction(
        yabai: Yabai,
        msg: AnyYabaiMessage,
        cmdMatch: YabaiCommandMatchResult,
        conn: WASocket,
    ): YabaiContextRedirect {
        return async (targetCommand, modifications = {}) => {
            if (!targetCommand.acceptsScope(msg.kind)) return
            const redirectMatch: YabaiCommandMatchResult = {
                used: {
                    prefix: cmdMatch.used.prefix,
                    command: targetCommand.meta.name,
                    fullCommand: cmdMatch.used.prefix + targetCommand.meta.name,
                    parent: cmdMatch.used.parent,
                },
                match: [targetCommand.meta.name] as RegExpExecArray,
                args: modifications.args ?? cmdMatch.args,
                query: modifications.query ?? cmdMatch.query,
                subcommand: undefined,
            }

            const filteredMods = Object.fromEntries(
                Object.entries(modifications).filter(
                    ([key]) => !['args', 'query', 'match', 'used', 'subcommand'].includes(key),
                ),
            )

            const newMessage = msg.clone({
                text: modifications.text ?? msg.text,
                ...filteredMods,
            })

            const redirectCtx = targetCommand.buildContext(yabai, newMessage, redirectMatch, conn)
            Object.assign(redirectCtx, modifications)

            await targetCommand.runCommand(targetCommand, redirectCtx as AnyYabaiContext)
        }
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

    private mergeSubcommands(source: Map<string, AnyCommand>): void {
        this.subcommands = new Map([...this.subcommands, ...source])
        this._subcommandsCache = null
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

export type InferContext<Cmd extends AnyCommand> = Parameters<Cmd['~Metadata']['handler']>[0]