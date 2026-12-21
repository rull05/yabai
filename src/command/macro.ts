import type { ConcurrencyOptions } from '../scheduler.js'
import type {
    CommandMetadata, EmptySingleton, InferOptions, MaybePromise, ModelReference, ModelRegistry, ResolveModels, ReservedContextKey,
    SingletonBase, YabaiCommandAfterHandler, YabaiCommandHandler, YabaiCommandOnError,
    YabaiCommandScope, YabaiContext, YabaiDeriveContext, YabaiErrorContext,
} from '../types/index.js'
import type { ExecutionControl, ExecutionOutcome, Guard, PolicyContext } from './control.js'
import type { CooldownOptions, RateLimitOptions } from './policy.js'

/** Factories run synchronously at declaration time, never during dispatch. */
export type MacroRegistry = Record<string, (input: any) => object>
export type MacroInput<F> = F extends (...args: infer A) => unknown ? A extends [] ? true : A[0] : never
export type MacroConfig<R extends MacroRegistry> = { [K in keyof R]?: MacroInput<R[K]> }
export type MacroExpansion<S extends YabaiCommandScope, M extends CommandMetadata<S>, T extends SingletonBase, R extends MacroRegistry> = {
    configure?: MacroConfig<R>
    requires?: 'groupMetadata'
    decorator?: Record<string, unknown>
    state?: Record<string, unknown>
    arguments?: Record<string, ModelReference<T['models']>>
    options?: Record<string, ModelReference<T['models']>>
    derive?: (ctx: YabaiDeriveContext<S, M, T>) => MaybePromise<Record<string, unknown> | ExecutionControl>
    resolve?: (ctx: YabaiContext<S, M, T>) => MaybePromise<Record<string, unknown> | ExecutionControl>
    guard?: Guard<PolicyContext<S>>
    authorize?: Guard<YabaiContext<S, M, T>>
    rateLimit?: RateLimitOptions
    cooldown?: CooldownOptions
    concurrency?: ConcurrencyOptions
    timeout?: number
    onBeforeAction?: YabaiCommandHandler<S, M, T>
    onAfterAction?: YabaiCommandAfterHandler<S, M, T>
    onError?: YabaiCommandOnError<S, Error, M, T>
    onFinally?: (ctx: YabaiErrorContext<S, M, T>, outcome: ExecutionOutcome) => MaybePromise<void>
    category?: string
    tags?: readonly string[]
}
export type MacroFactory<S extends YabaiCommandScope, M extends CommandMetadata<S>, T extends SingletonBase, R extends MacroRegistry> =
    (input: any) => MacroExpansion<S, M, T, R>

// Infer only keys guaranteed by the factory's return type. Conditional effects
// and optional config keys must not promise fields that may never be installed.
type RequiredKeys<T, K extends keyof T = keyof T> = [T] extends [never] ? never : K extends PropertyKey ? [T] extends [Record<K, unknown>] ? K : never : never
type KnownFields<T> = [T] extends [never] ? {} : string extends keyof T ? {} : {
    -readonly [K in RequiredKeys<T>]: T[K]
}
type Field<T, K extends PropertyKey> = K extends RequiredKeys<T> ? T[K & keyof T] : never
type CallbackFields<F> = [F] extends [never] ? {} : [F] extends [(...args: any[]) => infer V]
    ? KnownFields<Exclude<Awaited<V>, ExecutionControl>> : {}
type Join<U> = [U] extends [never] ? {} : (U extends unknown ? (arg: U) => void : never) extends (arg: infer I) => void ? I : {}
type Selected<R extends MacroRegistry, C> = Extract<RequiredKeys<C>, keyof R>
export type MacroDefinitionCheck<D extends MacroRegistry, R extends MacroRegistry, Allowed> = {
    [K in keyof D]: Exclude<keyof ReturnType<D[K]>, keyof Allowed> | (ReturnType<D[K]> extends { configure: infer C } ? Exclude<keyof C, keyof R> | InvalidInputs<R, C> : never) extends never ? D[K] : never
}
type Expansion<R extends MacroRegistry, K extends keyof R> = ReturnType<R[K]>
type EffectKeys = 'decorator' | 'store' | 'arguments' | 'options' | 'derive' | 'resolve'
type OutputField<E, K extends EffectKeys, Models extends ModelRegistry = {}> = K extends 'store' ? KnownFields<Field<E, 'state'>> :
    K extends 'derive' | 'resolve' ? CallbackFields<Field<E, K>> :
    K extends 'arguments' | 'options' ? InferOptions<'all', ResolveModels<Models, KnownFields<Field<E, K>>>> : KnownFields<Field<E, K>>
// Traverse nested declarations at the type level with the same finite depth as
// runtime. Intersect effects from distinct selected factories, not alternatives.
type Reachable<R extends MacroRegistry, C, D extends unknown[] = []> = D['length'] extends 8 ? never : {
    [N in Selected<R, C>]: N | Reachable<R, Field<Expansion<R, N>, 'configure'>, [...D, 0]>
}[Selected<R, C>]
type Collect<R extends MacroRegistry, C, K extends EffectKeys, Models extends ModelRegistry = {}, N extends keyof R = Reachable<R, C>> = Join<{
    [P in N]: OutputField<Expansion<R, P>, K, Models>
}[N]>
// Compare distinct reachable factories rather than paths: diamond dependencies
// count once, while separately declared effects cannot claim the same field.
type OwnContextKeys<R extends MacroRegistry, N extends keyof R> = N extends keyof R ?
    keyof OutputField<Expansion<R, N>, 'decorator'> | keyof OutputField<Expansion<R, N>, 'derive'> | keyof OutputField<Expansion<R, N>, 'resolve'> : never
type OwnKeys<R extends MacroRegistry, N extends keyof R, K extends EffectKeys> = N extends keyof R ? keyof OutputField<Expansion<R, N>, K> : never
type CollidingMacros<R extends MacroRegistry, C, N extends keyof R = Reachable<R, C>> = {
    [P in N]: Extract<OwnContextKeys<R, P>, OwnContextKeys<R, Exclude<N, P>>> |
        Extract<OwnKeys<R, P, 'store'>, OwnKeys<R, Exclude<N, P>, 'store'>> |
        Extract<OwnKeys<R, P, 'options'>, OwnKeys<R, Exclude<N, P>, 'options'>> |
        Extract<OwnKeys<R, P, 'arguments'>, OwnKeys<R, Exclude<N, P>, 'arguments'>>
}[N]
type InvalidInputs<R extends MacroRegistry, C> = {
    [K in Selected<R, C>]: [C[K & keyof C]] extends [MacroInput<R[K]>] ? never : K
}[Selected<R, C>]
export type MacroCompositionCheck<A extends MacroRegistry, B extends MacroRegistry> = [
    { [K in keyof A & keyof B]: [A[K]] extends [B[K]] ? [B[K]] extends [A[K]] ? never : K : K }[keyof A & keyof B]
] extends [never] ? [] : [never]
export type ConfiguredSingleton<S extends SingletonBase, R extends MacroRegistry, C> = {
    [K in keyof EmptySingleton]: K extends EffectKeys ? S[K] & Collect<R, C, K, S['models']> : S[K]
}
type OutputKeys<R extends MacroRegistry, C, K extends EffectKeys> = keyof Collect<R, C, K>
type ContextEffectKeys<R extends MacroRegistry, C> = OutputKeys<R, C, 'decorator'> | OutputKeys<R, C, 'derive'> | OutputKeys<R, C, 'resolve'>
export type ConfiguredMetadata<M, R extends MacroRegistry, C> = [Extract<keyof C, keyof R>] extends [never] ? M : Omit<M, 'category' | 'tags'> & {
    category: string
    tags: string[]
}
export type ConfigurationCheck<S extends SingletonBase, R extends MacroRegistry, C> = [
    Exclude<keyof C, keyof R> | InvalidInputs<R, C> | CollidingMacros<R, C> |
    Extract<ContextEffectKeys<R, C>, ReservedContextKey | keyof S['decorator'] | keyof S['derive'] | keyof S['resolve']> |
    Extract<OutputKeys<R, C, 'decorator'>, OutputKeys<R, C, 'derive'> | OutputKeys<R, C, 'resolve'>> |
    Extract<OutputKeys<R, C, 'derive'>, OutputKeys<R, C, 'resolve'>> |
    Extract<OutputKeys<R, C, 'store'>, keyof S['store'] | keyof Object | 'prototype'> |
    Extract<OutputKeys<R, C, 'arguments'>, keyof S['arguments']> |
    Extract<OutputKeys<R, C, 'options'>, keyof S['options']>
] extends [never] ? [] : [never]

export type MacroErrorCode = 'INVALID_MACRO' | 'UNKNOWN_MACRO' | 'MACRO_CONFLICT' | 'MACRO_CYCLE' | 'MACRO_LIMIT'
export class MacroError extends Error {
    constructor(public readonly code: MacroErrorCode, message: string) {
        super(message)
        this.name = 'MacroError'
    }
}
export type RuntimeMacro = (input: unknown) => object
export type AppliedMacro = Readonly<{ factory: RuntimeMacro; input: unknown }>
const EFFECTS = new Set(['configure', 'requires', 'decorator', 'state', 'arguments', 'options', 'derive', 'resolve', 'guard', 'authorize', 'rateLimit', 'cooldown', 'concurrency', 'timeout', 'onBeforeAction', 'onAfterAction', 'onError', 'onFinally', 'category', 'tags'])
export function macroEntries(value: unknown, label: string): [string, unknown][] {
    if (!value || typeof value !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) {
        throw new MacroError('INVALID_MACRO', `${label} must be a plain object`)
    }
    return Reflect.ownKeys(value).map(key => {
        const descriptor = Object.getOwnPropertyDescriptor(value, key)!
        if (typeof key !== 'string' || !key || key in Object.prototype || key === 'prototype' || !descriptor.enumerable || !('value' in descriptor)) {
            throw new MacroError('INVALID_MACRO', `Invalid ${label} key: ${String(key)}`)
        }
        return [key, descriptor.value]
    })
}

/** Merge definitions transactionally. Same factory identity is safe to share. */
export function mergeMacroDefinitions(target: ReadonlyMap<string, RuntimeMacro>, entries: Iterable<[string, RuntimeMacro]>): Map<string, RuntimeMacro> {
    const next = new Map(target)
    for (const [name, factory] of entries) {
        if (typeof factory !== 'function') throw new MacroError('INVALID_MACRO', `Macro ${name} must be a factory`)
        if (next.has(name) && next.get(name) !== factory) throw new MacroError('MACRO_CONFLICT', `Duplicate macro definition: ${name}`)
        next.set(name, factory)
    }
    return next
}

/** Dependencies expand first, exactly once per command/configuration identity. */
export function expandMacros(registry: ReadonlyMap<string, RuntimeMacro>, previous: ReadonlyMap<string, AppliedMacro>, config: unknown, apply: (name: string, effects: [string, unknown][]) => void): Map<string, AppliedMacro> {
    const next = new Map(previous)
    const active = new Set<string>()
    let visits = 0
    const expand = (input: unknown, depth: number) => {
        for (const [name, value] of macroEntries(input, 'macro configuration')) {
            if (++visits > 256 || depth >= 8) throw new MacroError('MACRO_LIMIT', 'Macro expansion limit exceeded (8 levels, 256 visits)')
            if (active.has(name)) throw new MacroError('MACRO_CYCLE', `Macro cycle: ${[...active, name].join(' -> ')}`)
            const factory = registry.get(name)
            if (!factory) throw new MacroError('UNKNOWN_MACRO', `Unknown macro: ${name}`)
            const existing = next.get(name)
            if (existing) {
                if (existing.factory !== factory || !Object.is(existing.input, value)) throw new MacroError('MACRO_CONFLICT', `Conflicting configuration for macro: ${name}`)
                continue
            }
            active.add(name)
            try {
                const result = factory(value)
                if (result instanceof Promise) {
                    // Rejected unsupported async factories must not create an unhandled rejection.
                    void result.catch(() => {})
                    throw new MacroError('INVALID_MACRO', `Macro ${name} must expand synchronously`)
                }
                const effects = macroEntries(result, `expansion of ${name}`)
                for (const [key] of effects) if (!EFFECTS.has(key)) throw new MacroError('INVALID_MACRO', `Unknown effect ${key} in macro ${name}`)
                const nested = effects.find(([key]) => key === 'configure')
                if (nested && nested[1] !== undefined) expand(nested[1], depth + 1)
                apply(name, effects.filter(([key]) => key !== 'configure'))
                next.set(name, Object.freeze({ factory, input: value }))
            } finally { active.delete(name) }
        }
    }
    expand(config, 0)
    return next
}
