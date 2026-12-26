import { checkCancellation } from '../scheduler.js'
import type { AnyYabaiContext, MaybePromise } from '../types/index.js'
import { ExecutionError } from './control.js'

/** Action-only middleware. next executes the current action at most once, in the same context. */
export type ActionWrapper<C = AnyYabaiContext> = (context: C, next: () => Promise<unknown>) => MaybePromise<unknown>
type Action = (context: AnyYabaiContext) => MaybePromise<unknown>

export function wrapActions(handlers: readonly Action[], wrappers: readonly ActionWrapper[]): readonly Action[] {
    if (!wrappers.length) return handlers
    return handlers.map(handler => wrappers.reduceRight<Action>((inner, wrapper) => async context => {
        let closed = false
        let pending: Promise<unknown> | undefined
        const next = () => {
            if (closed || pending) throw new ExecutionError('INVALID_WRAPPER', 'Action wrapper next() can only be called once during its invocation')
            // Assign pending before user code runs, and observe rejection even if a wrapper forgets to await it.
            pending = Promise.resolve().then(() => { checkCancellation(context); return inner(context) })
            void pending.catch(() => {})
            return pending
        }
        try { return await wrapper(context, next) }
        finally {
            closed = true
            // Never let a detached next() continue past finalization. The wrapper owns its result/error policy.
            if (pending) await pending.catch(() => {})
        }
    }, handler))
}
