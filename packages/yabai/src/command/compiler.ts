import { checkCancellation, cancellationReason } from '../scheduler.js'
import { hasActiveTrace, traceSpan, traceStatus } from '../trace.js'
import type { AnyCommand, AnyYabaiContext, HookStore } from '../types/index.js'
import { checkGuard, normalizeError, runBeforeHook, traceControlSpan, type ExecutionAccess } from './executor.js'
import { PRIORITY } from './hooks.js'
import { isExecutionControl, type ExecutionControl, type ExecutionOutcome, type ExecutionStage, type PolicyContext } from './control.js'
import { admitPolicies } from './policy.js'
import { resetValidation } from './validation.js'
import { wrapActions } from './wrapper.js'

export type ExecutionMode = 'dynamic' | 'compiled'
export type ExecutionPlanInfo = Readonly<{ revision: number; stages: readonly ExecutionStage[]; handlers: number; finalizers: number; errorHooks: number }>
export type ExecutionPlan = Readonly<{ info: ExecutionPlanInfo; execute(context: AnyYabaiContext): Promise<void> }>

type Frame = { context: AnyYabaiContext; stage: ExecutionStage; results: unknown[]; tracing: boolean }
type Step = (frame: Frame) => Promise<ExecutionControl | undefined> | ExecutionControl | undefined

/** Compile only declaration-dependent work. Context, replies, quotas and errors remain per execution. */
export function compileExecution(target: AnyCommand, access: ExecutionAccess, revision: number): ExecutionPlan {
    const steps: Step[] = []
    const stages: ExecutionStage[] = []
    const add = (stage: ExecutionStage, run: Step) => {
        stages.push(stage)
        steps.push(frame => { frame.stage = stage; return frame.tracing ? traceControlSpan(stage, () => run(frame)) : run(frame) })
    }
    // Copy descriptors, not callback state; snapshots are private to this plan.
    const before = (access.getHooks('beforeHandle') ?? []).map(h => ({ ...h }))
    const after = (access.getHooks('afterHandle') ?? []).map(h => h.fn)
    const errors = (access.getHooks('error') ?? []).map(h => h.fn)
    const handlers = wrapActions([...target.handler], access.wrappers)
    const earlyGuards = [...access.earlyGuards]
    const resolvedGuards = [...access.resolvedGuards]
    const policies = [...access.policies]
    const finalizers = [...access.finalizers].reverse()
    const respond = access.respond
    if (earlyGuards.length) add('guard', async ({ context }) => {
        const policyContext = Object.freeze({ kind: context.kind, sender: context.sender, chat: context.chat, key: context.key, text: context.text }) as PolicyContext
        for (const guard of earlyGuards) {
            checkCancellation(context)
            const result = await checkGuard(guard, policyContext)
            checkCancellation(context)
            if (result) return result
        }
    })
    for (const hook of before) {
        if (hook.priority >= PRIORITY.BEFORE_ACTION) continue
        const stage = hook.subType === 'arguments' || hook.subType === 'options' ? 'validation' : hook.subType === 'resolve' ? 'resolve' : hook.priority === PRIORITY.DERIVE ? 'derive' : 'prepare'
        add(stage, ({ context }) => runBeforeHook(hook, context))
    }
    if (resolvedGuards.length) add('authorize', async ({ context }) => {
        for (const guard of resolvedGuards) {
            checkCancellation(context)
            const result = await checkGuard(guard, context)
            checkCancellation(context)
            if (result) return result
        }
    })
    if (policies.length) add('rateLimit', ({ context }) => admitPolicies(policies, context))
    for (const hook of before) {
        if (hook.priority < PRIORITY.BEFORE_ACTION) continue
        add('beforeAction', ({ context }) => runBeforeHook(hook, context))
    }
    if (handlers.length === 1) {
        const handler = handlers[0]
        add('action', async ({ context, results }) => {
            checkCancellation(context)
            const result = await handler(context)
            checkCancellation(context)
            if (isExecutionControl(result)) return result
            await respond(context, result)
            results.push(result)
        })
    } else add('action', async ({ context, results }) => {
        if (!handlers.length) context.conn?.logger?.warn({ command: target.meta.name || '(unnamed)' }, 'command matched but has no handler')
        for (const handler of handlers) {
            checkCancellation(context)
            const result = await handler(context)
            checkCancellation(context)
            if (isExecutionControl(result)) return result
            await respond(context, result)
            results.push(result)
        }
    })
    if (after.length) add('afterAction', async ({ context, results }) => {
        const ctxWithResult = Object.assign(context, { result: results })
        for (const fn of after) {
            checkCancellation(context)
            const result = await fn(ctxWithResult)
            checkCancellation(context)
            if (isExecutionControl(result)) return result
            await respond(context, result)
        }
    })
    const info = Object.freeze({ revision, stages: Object.freeze(stages), handlers: handlers.length, finalizers: finalizers.length, errorHooks: errors.length })
    return Object.freeze({ info, async execute(context: AnyYabaiContext) {
        const frame: Frame = { context, stage: 'guard', results: [], tracing: hasActiveTrace() }
        let outcome: ExecutionOutcome | undefined
        try {
            resetValidation(context, true)
            for (const step of steps) {
                checkCancellation(context)
                const pending = step(frame)
                const control = pending instanceof Promise ? await pending : pending
                checkCancellation(context)
                if (control) {
                    if (control.kind === 'stop' && control.response !== undefined) await respond(context, control.response)
                    outcome = Object.freeze({ kind: control.kind === 'stop' ? 'stopped' : 'skipped', stage: frame.stage })
                    traceStatus(outcome.kind)
                    return
                }
            }
            outcome = Object.freeze({ kind: 'completed', results: Object.freeze([...frame.results]) })
        } catch (err) {
            const error = normalizeError(cancellationReason(context, err))
            outcome = Object.freeze({ kind: 'failed', stage: frame.stage, error })
            traceStatus('error')
            await traceSpan('error', async () => {
                if (errors.length) {
                    for (const fn of errors) {
                        const result = await fn(context, error)
                        if (isExecutionControl(result)) {
                            if (result.kind === 'stop' && result.response !== undefined) await respond(context, result.response)
                            break
                        }
                        await respond(context, result)
                    }
                } else context.conn?.logger?.error({ err: error, command: target.meta.name || '(unnamed)' }, 'unhandled command error')
            })
        } finally {
            if (finalizers.length) {
                const failures: unknown[] = []
                await traceSpan('finalize', async () => {
                    for (const finalize of finalizers) {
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
    } })
}
