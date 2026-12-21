import { installConversation } from '../conversation.js'
import { installSignal, checkCancellation } from '../scheduler.js'
import { commandTokens, quoteCommandArgument } from '../utils/lexer.js'
import { ExecutionError } from './control.js'
import { extendContext } from './context-fields.js'
import type { RuntimeConnection } from '../transport/types.js'
import type { Yabai } from '../yabai/yabai.js'
import type { AnyCommand, AnyYabaiContext, AnyYabaiMessage, YabaiCommandMatchResult, YabaiContextRedirect } from '../types/index.js'

const redirectPaths = new WeakMap<object, readonly AnyCommand[]>()
const MAX_REDIRECT_DEPTH = 32
export function redirectPath(message: object, target: AnyCommand): readonly AnyCommand[] {
    return redirectPaths.get(message) ?? [target]
}

type RedirectAccess = {
    prepare?(command: AnyCommand, message: AnyYabaiMessage): Promise<void> | undefined
    acceptsScope(command: AnyCommand, kind: AnyYabaiMessage['kind']): boolean
    buildContext(command: AnyCommand, yabai: Yabai<any, any>, msg: AnyYabaiMessage, match: YabaiCommandMatchResult, conn: RuntimeConnection): AnyYabaiContext
}

/** Construct the target context on the supplied per-dispatch message clone. */
export function buildContext(
    target: AnyCommand,
    yabai: Yabai<any, any>,
    msg: AnyYabaiMessage,
    match: YabaiCommandMatchResult,
    conn: RuntimeConnection,
    redirect: YabaiContextRedirect,
): AnyYabaiContext {
    const context = Object.assign(msg, match, {
        conn,
        command: target,
        yabai,
        redirect,
        store: target.store,
        options: {},
        subcommands: target.getSubcommands(),
    })
    installSignal(context)
    installConversation(context as unknown as AnyYabaiContext)
    extendContext(context, target.decorator)
    return context as unknown as AnyYabaiContext
}

export function createRedirectFunction(
    yabai: Yabai<any, any>,
    msg: AnyYabaiMessage,
    cmdMatch: YabaiCommandMatchResult,
    conn: RuntimeConnection,
    path: readonly AnyCommand[],
    access: RedirectAccess,
): YabaiContextRedirect {
    return async (targetCommand, modifications = {}) => {
        checkCancellation(msg)
        // Keep the previous scope-mismatch no-op for compatibility; never execute the target.
        if (typeof yabai.isCommandAllowed === 'function' && !yabai.isCommandAllowed(targetCommand)) {
            throw new ExecutionError('INVALID_POLICY', 'Redirect target is outside the application policy tree')
        }
        if (!access.acceptsScope(targetCommand, msg.kind)) return
        if (path.includes(targetCommand)) throw new ExecutionError('REDIRECT_CYCLE', 'Command redirect cycle detected')
        if (path.length >= MAX_REDIRECT_DEPTH) throw new ExecutionError('REDIRECT_DEPTH', 'Command redirect depth exceeded')
        for (const key of Object.keys(modifications)) {
            if (key !== 'text' && key !== 'query' && key !== 'args') throw new TypeError(`Invalid redirect input: ${key}`)
        }
        if (modifications.text !== undefined && typeof modifications.text !== 'string' ||
            modifications.query !== undefined && typeof modifications.query !== 'string' ||
            modifications.args !== undefined && (!Array.isArray(modifications.args) || modifications.args.some(arg => typeof arg !== 'string'))) {
            throw new TypeError('Redirect input must contain text, query or string tokens')
        }
        const query = modifications.query ?? (modifications.args ? modifications.args.map(quoteCommandArgument).join(' ') : cmdMatch.query)
        const args = modifications.query !== undefined ? commandTokens(query) : modifications.args ?? commandTokens(query)
        const redirectMatch: YabaiCommandMatchResult = {
            used: {
                prefix: cmdMatch.used.prefix,
                command: targetCommand.meta.name,
                fullCommand: cmdMatch.used.prefix + targetCommand.meta.name,
                parent: cmdMatch.used.parent,
            },
            match: [targetCommand.meta.name] as RegExpExecArray,
            args: [...args],
            query,
            subcommand: undefined,
        }

        const newMessage = msg.clone({ text: modifications.text ?? msg.text })
        redirectPaths.set(newMessage, [...path, targetCommand])
        const hydration = access.prepare?.(targetCommand, newMessage)
        if (hydration) await hydration
        const redirectCtx = access.buildContext(targetCommand, yabai, newMessage, redirectMatch, conn)

        await targetCommand.runCommand(targetCommand, redirectCtx as AnyYabaiContext)
    }
}
