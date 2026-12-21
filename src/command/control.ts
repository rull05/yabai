import type { AnyYabaiMessage, MaybePromise, YabaiCommandScope } from '../types/index.js'

const CONTROL = Symbol('yabai.executionControl')
export type ExecutionControl = Readonly<{
    [CONTROL]: true
    kind: 'stop' | 'skip'
    response?: unknown
}>

/** Stop this execution, optionally replying. Does not stop other routing candidates. */
export function stop(response?: unknown): ExecutionControl {
    return Object.freeze({ [CONTROL]: true as const, kind: 'stop' as const, response })
}

/** Stop this execution silently. */
export function skip(): ExecutionControl {
    return Object.freeze({ [CONTROL]: true as const, kind: 'skip' as const })
}

export function isExecutionControl(value: unknown): value is ExecutionControl {
    return typeof value === 'object' && value !== null && (value as ExecutionControl)[CONTROL] === true
}

export type ExecutionErrorCode = 'EXECUTION_TIMEOUT' | 'EXECUTION_CANCELLED' | 'INVALID_WRAPPER' | 'INVALID_GUARD' | 'REDIRECT_CYCLE' | 'REDIRECT_DEPTH' | 'INVALID_POLICY' | 'POLICY_CAPACITY' | 'POLICY_IDENTITY'
export class ExecutionError extends Error {
    constructor(public readonly code: ExecutionErrorCode, message: string) {
        super(message)
        this.name = 'ExecutionError'
    }
}

export type GuardResult = boolean | ExecutionControl
// Keep inherited guards independent of leaf-specific decorators and validated fields.
type PolicyFields<M extends AnyYabaiMessage> = M extends unknown ? Readonly<Pick<M, 'kind' | 'sender' | 'chat' | 'key' | 'text'>> : never
export type PolicyContext<S extends YabaiCommandScope = 'all'> = PolicyFields<Extract<AnyYabaiMessage, { kind: S extends 'all' ? 'group' | 'private' : S }>>
export type Guard<C> = (context: C) => MaybePromise<GuardResult>
export type ExecutionStage = 'guard' | 'prepare' | 'derive' | 'validation' | 'resolve' | 'authorize' | 'rateLimit' | 'beforeAction' | 'action' | 'afterAction'
export type ExecutionOutcome = Readonly<
    | { kind: 'completed'; results: readonly unknown[] }
    | { kind: 'stopped' | 'skipped'; stage: ExecutionStage }
    | { kind: 'failed'; stage: ExecutionStage; error: Error }
>
