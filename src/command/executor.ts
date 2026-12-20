import type { AnyCommand, AnyYabaiContext, AnyYabaiMessage, HookStore } from '../types/index.js'
import { isPlainObject } from '../utils/index.js'
import { mergeHookResult } from './hooks.js'
import { resetValidation } from './validation.js'

type ExecutionAccess = {
    getHooks<E extends keyof HookStore>(event: E): HookStore[E] | undefined
    respond(context: AnyYabaiContext, result: unknown): Promise<void>
}

/** Run a matched command. Scope is checked by Command.runCommand before entering. */
export async function executeCommand(target: AnyCommand, context: AnyYabaiContext, access: ExecutionAccess): Promise<void> {
    try {
        resetValidation(context)
        if (await runBeforeHooks(access, context)) return
        const results = await runHandlers(target, access, context)
        await runAfterHooks(access, context, results)
    } catch (err) {
        await handleError(target, access, context, err)
    }
}

export async function processHearsHooks(message: AnyYabaiMessage, hooks: HookStore['hears'] | undefined): Promise<boolean> {
    if (!hooks) return false

    for (const { fn } of hooks) {
        if (await fn(message)) return true
    }
    return false
}

async function runBeforeHooks(access: ExecutionAccess, context: AnyYabaiContext): Promise<boolean> {
    const hooks = access.getHooks('beforeHandle')
    if (!hooks) return false

    for (const { fn, subType } of hooks) {
        const result = await fn(context)

        if (!subType) {
            if (result) {
                await access.respond(context, result)
                return true
            }
            continue
        }

        if (subType === 'resolve' || isPlainObject(result)) {
            mergeHookResult(context, result, subType)
        }
    }
    return false
}

async function runHandlers(target: AnyCommand, access: ExecutionAccess, context: AnyYabaiContext): Promise<unknown[]> {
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
        await access.respond(context, result)
        results.push(result)
    }
    return results
}

async function runAfterHooks(
    access: ExecutionAccess,
    context: AnyYabaiContext,
    results: unknown[],
): Promise<void> {
    const hooks = access.getHooks('afterHandle')
    if (!hooks) return

    const ctxWithResult = Object.assign(context, { result: results })
    for (const { fn } of hooks) {
        const afterResult = await fn(ctxWithResult)
        await access.respond(context, afterResult)
    }
}

async function handleError(
    target: AnyCommand,
    access: ExecutionAccess,
    context: AnyYabaiContext,
    err: unknown,
): Promise<void> {
    const error = err instanceof Error ? err : new Error(String(err))
    const handlers = access.getHooks('error')

    if (handlers?.length) {
        for (const { fn } of handlers) {
            const result = await fn(context, error)
            await access.respond(context, result)
        }
    } else {
        context.conn?.logger?.error(
            { err: error, command: target.meta.name || '(unnamed)' },
            'unhandled command error',
        )
    }
}
