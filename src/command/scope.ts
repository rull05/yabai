import type { AnyYabaiContext, EmptySingleton, HookStore, MaybePromise, Option, SingletonBase } from '../types/index.js'
import type { Guard, ExecutionOutcome } from './control.js'

/** Visibility of ordinary command declarations within a mounted command tree. */
export type LifecycleVisibility = 'local' | 'scoped' | 'global'
export type ExportedSingleton<S extends SingletonBase> = Omit<S, 'subcommands'> & { subcommands: {} }
export type ChildSingleton<S extends SingletonBase, V extends LifecycleVisibility, G extends SingletonBase | undefined> =
    V extends 'local' ? G extends SingletonBase ? G : EmptySingleton : ExportedSingleton<S>
export type ChildGlobal<S extends SingletonBase, V extends LifecycleVisibility, G extends SingletonBase | undefined> =
    V extends 'global' ? ExportedSingleton<S> : G

/** A declaration snapshot, not an execution context. State cells remain shared. */
export interface ScopeSnapshot {
    readonly decorator: Record<string, unknown>
    readonly store: Record<string, unknown>
    readonly stateKeys: readonly string[]
    readonly options: ReadonlyMap<string, Option>
    readonly arguments: ReadonlyMap<string, Option>
    readonly hooks: Partial<HookStore>
    readonly resolvedGuards: readonly Guard<AnyYabaiContext>[]
    readonly finalizers: readonly ((context: AnyYabaiContext, outcome: ExecutionOutcome) => MaybePromise<void>)[]
}

export function bindState(target: Record<string, unknown>, source: Record<string, unknown>, keys: readonly string[]): void {
    for (const key of keys) Object.defineProperty(target, key, {
        enumerable: true,
        configurable: false,
        get: () => source[key],
        set: value => { source[key] = value },
    })
}
