import type { WASocket } from 'baileys'
import type { Yabai } from '../yabai/yabai.js'
import type { AnyCommand, AnyYabaiContext, AnyYabaiMessage, YabaiCommandMatchResult, YabaiContextRedirect } from '../types/index.js'

type RedirectAccess = {
    acceptsScope(command: AnyCommand, kind: AnyYabaiMessage['kind']): boolean
    buildContext(command: AnyCommand, yabai: Yabai, msg: AnyYabaiMessage, match: YabaiCommandMatchResult, conn: WASocket): AnyYabaiContext
}

/** Construct the target context on the supplied per-dispatch message clone. */
export function buildContext(
    target: AnyCommand,
    yabai: Yabai,
    msg: AnyYabaiMessage,
    match: YabaiCommandMatchResult,
    conn: WASocket,
    redirect: YabaiContextRedirect,
): AnyYabaiContext {
    return Object.assign(msg, match, {
        conn,
        command: target,
        yabai,
        redirect,
        store: target.store,
        options: {},
        subcommands: target.getSubcommands(),
    }, target.decorator) as unknown as AnyYabaiContext
}

export function createRedirectFunction(
    yabai: Yabai,
    msg: AnyYabaiMessage,
    cmdMatch: YabaiCommandMatchResult,
    conn: WASocket,
    access: RedirectAccess,
): YabaiContextRedirect {
    return async (targetCommand, modifications = {}) => {
        if (!access.acceptsScope(targetCommand, msg.kind)) return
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

        const redirectCtx = access.buildContext(targetCommand, yabai, newMessage, redirectMatch, conn)
        Object.assign(redirectCtx, modifications)

        await targetCommand.runCommand(targetCommand, redirectCtx as AnyYabaiContext)
    }
}
