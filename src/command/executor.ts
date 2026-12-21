import { checkCancellation, cancellationReason } from '../scheduler.js'
import { hasActiveTrace, traceSpan, traceStatus } from '../trace.js'
import type { AnyCommand, AnyYabaiContext, AnyYabaiMessage, HookStore, MaybePromise } from '../types/index.js'
import { isPlainObject } from '../utils/index.js'
import { mergeHookResult, PRIORITY } from './hooks.js'
import { resetValidation } from './validation.js'
import { ExecutionError, isExecutionControl, skip, stop, type ExecutionControl, type ExecutionStage, type ExecutionOutcome, type Guard, type PolicyContext } from './control.js'
import { admitPolicies, type RatePolicy } from './policy.js'
import { sendCommandResponse } from './response.js'
import { wrapActions, type ActionWrapper } from './wrapper.js'

export type ExecutionAccess = {
    getHooks<E extends keyof HookStore>(event: E): HookStore[E] | undefined
    respond(context: AnyYabaiContext, result: unknown): Promise<void>
    wrappers: readonly ActionWrapper[]
    earlyGuards: readonly Guard<PolicyContext>[]
    resolvedGuards: readonly Guard<AnyYabaiContext>[]
    policies: readonly RatePolicy[]
    finalizers: readonly ((context: AnyYabaiContext, outcome: ExecutionOutcome) => MaybePromise<void>)[]
}

export function normalizeError(error: unknown): Error {
    if (error instanceof Error) return error
    try { return new Error(String(error)) } catch { return new Error('Non-Error value thrown', { cause: error }) }
}

/** Dynamic reference engine. Security stages cannot be reordered by hook priorities. */
export async function executeCommand(target: AnyCommand, context: AnyYabaiContext, access: ExecutionAccess): Promise<void> {
    let stage: ExecutionStage = 'guard'
    let outcome: ExecutionOutcome | undefined
    const finishControl = async (control: ExecutionControl) => {
        if (control.kind === 'stop' && control.response !== undefined) await access.respond(context, control.response)
        outcome = Object.freeze({ kind: control.kind === 'stop' ? 'stopped' : 'skipped', stage })
        traceStatus(outcome.kind)
    }
    // Snapshot registrations for this execution; changes apply to subsequent executions.
    const before = [...(access.getHooks('beforeHandle') ?? [])]
    const after = [...(access.getHooks('afterHandle') ?? [])]
    const errors = [...(access.getHooks('error') ?? [])]
    const handlers = wrapActions([...(target.handler ?? [])], access.wrappers)
    try {
        checkCancellation(context)
        resetValidation(context)
        if (access.earlyGuards.length) {
            const policyContext = Object.freeze({ kind: context.kind, sender: context.sender, chat: context.chat, key: context.key, text: context.text }) as PolicyContext
            const result = await traceControlSpan('guard', async () => {
                for (const guard of access.earlyGuards) {
                    checkCancellation(context)
                    const control = await checkGuard(guard, policyContext)
                    checkCancellation(context)
                    if (control) return control
                }
            })
            if (result) { await finishControl(result); return }
        }
        stage = 'prepare'
        for (const hook of before) {
            if (hook.priority >= PRIORITY.BEFORE_ACTION) continue
            stage = hook.subType === 'arguments' || hook.subType === 'options' ? 'validation' : hook.subType === 'resolve' ? 'resolve' : hook.priority === PRIORITY.DERIVE ? 'derive' : 'prepare'
            const result = await traceControlSpan(stage, () => runBeforeHook(hook, context))
            if (result) { await finishControl(result); return }
        }
        stage = 'authorize'
        if (access.resolvedGuards.length) {
            const result = await traceControlSpan(stage, async () => {
                for (const guard of access.resolvedGuards) {
                    checkCancellation(context)
                    const control = await checkGuard(guard, context)
                    checkCancellation(context)
                    if (control) return control
                }
            })
            if (result) { await finishControl(result); return }
        }
        stage = 'rateLimit'
        checkCancellation(context)
        const rejected = access.policies.length ? traceControlSpan(stage, () => admitPolicies(access.policies, context)) : admitPolicies(access.policies, context)
        if (rejected) { await finishControl(rejected); return }
        stage = 'beforeAction'
        for (const hook of before) {
            if (hook.priority < PRIORITY.BEFORE_ACTION) continue
            const result = await traceControlSpan(stage, () => runBeforeHook(hook, context))
            if (result) { await finishControl(result); return }
        }
        stage = 'action'
        if (!handlers.length) context.conn?.logger?.warn({ command: target.meta.name || '(unnamed)' }, 'command matched but has no handler')
        const results: unknown[] = []
        const actionControl = await traceControlSpan(stage, async () => {
            for (const handler of handlers) {
                checkCancellation(context)
                const result = await handler(context)
                checkCancellation(context)
                if (isExecutionControl(result)) return result
                await access.respond(context, result)
                results.push(result)
            }
        })
        if (actionControl) { await finishControl(actionControl); return }
        stage = 'afterAction'
        if (after.length) {
            const control = await traceControlSpan(stage, async () => {
                const ctxWithResult = Object.assign(context, { result: results })
                for (const { fn } of after) {
                    checkCancellation(context)
                    const result = await fn(ctxWithResult)
                    checkCancellation(context)
                    if (isExecutionControl(result)) return result
                    await access.respond(context, result)
                }
            })
            if (control) { await finishControl(control); return }
        }
        checkCancellation(context)
        outcome = Object.freeze({ kind: 'completed', results: Object.freeze([...results]) })
    } catch (err) {
        const error = normalizeError(cancellationReason(context, err))
        outcome = Object.freeze({ kind: 'failed', stage, error })
        traceStatus('error')
        await traceSpan('error', async () => {
            if (errors.length) {
                for (const { fn } of errors) {
                    const result = await fn(context, error)
                    if (isExecutionControl(result)) {
                        if (result.kind === 'stop' && result.response !== undefined) await access.respond(context, result.response)
                        break
                    }
                    await access.respond(context, result)
                }
            } else context.conn?.logger?.error({ err: error, command: target.meta.name || '(unnamed)' }, 'unhandled command error')
        })
    } finally {
        // Cleanup is LIFO, including when an error hook itself throws. Never skip later cleanup.
        const failures: unknown[] = []
        if (access.finalizers.length) await traceSpan('finalize', async () => {
            for (const finalize of [...access.finalizers].reverse()) {
                try { await finalize(context, outcome!) } catch (err) { failures.push(err) }
            }
            if (failures.length) traceStatus('error')
        })
        if (failures.length) {
            traceStatus('error')
            context.conn?.logger?.error({ err: new AggregateError(failures, 'Command finalization failed'), command: target.meta.name }, 'command finalization failed')
        }
    }
}

export async function checkGuard<C>(guard: Guard<C>, context: C): Promise<ExecutionControl | undefined> {
    const result = await guard(context)
    if (result === true) return
    if (result === false) return skip()
    if (isExecutionControl(result)) return result
    throw new ExecutionError('INVALID_GUARD', 'Guard must return true, false, stop() or skip()')
}

export async function processHearsHooks(message: AnyYabaiMessage, hooks: HookStore['hears'] | undefined): Promise<boolean> {
    if (!hooks) return false
    for (const { fn } of hooks) {
        const result = await fn(message)
        if (isExecutionControl(result)) {
            if (result.kind === 'stop' && result.response !== undefined) await sendCommandResponse(message as unknown as AnyYabaiContext, result.response)
            return true
        }
        if (result) return true
    }
    return false
}

export async function runBeforeHook({ fn, subType }: HookStore['beforeHandle'][number], context: AnyYabaiContext): Promise<ExecutionControl | undefined> {
    checkCancellation(context)
    const result = await fn(context)
    checkCancellation(context)
    if (isExecutionControl(result)) return result
    if (!subType) {
        // Preserve legacy truthy before-hook cancellation. New guards are strict.
        if (result) return stop(result)
    } else if (subType === 'resolve' || isPlainObject(result)) mergeHookResult(context, result, subType)
}

/** Record control results as stage outcomes without changing their meaning. */
export function traceControlSpan<T extends ExecutionControl | undefined | void | Promise<ExecutionControl | undefined | void>>(stage: ExecutionStage, fn: () => T): T {
    if (!hasActiveTrace()) return fn()
    return traceSpan(stage, () => {
        const result = fn()
        const mark = (value: unknown) => { if (isExecutionControl(value)) traceStatus(value.kind === 'stop' ? 'stopped' : 'skipped') }
        if (result instanceof Promise) return result.then(value => { mark(value); return value }) as T
        mark(result)
        return result
    })
}
