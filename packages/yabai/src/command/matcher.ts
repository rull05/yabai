import type { AnyCommand, AnyYabaiMessage, YabaiCommandMatchResult } from '../types/index.js'
import { commandTokens } from '../utils/lexer.js'
import { matchCommandHead } from './prefix.js'

type ChildLookup = (command: AnyCommand, name: string) => AnyCommand | undefined

/** Authoritative matching after candidate selection. Does not expose the mutable metadata proxy. */
export function matchCommand(
    root: AnyCommand,
    msg: AnyYabaiMessage,
    pattern: RegExp,
    prefixes: readonly string[],
    childAt: ChildLookup,
): YabaiCommandMatchResult | null {
    const head = matchCommandHead(String(msg.text ?? ''), prefixes)
    if (!head) return null
    const { usedPrefix, afterPrefix, commandCandidate } = head

    pattern.lastIndex = 0
    const patternMatch = pattern.exec(commandCandidate)
    if (!patternMatch) return null

    // Match only literal, unquoted subcommand names. Do not tokenize the entire
    // remaining query until the target is known.
    let targetCommand = root
    let queryStart = commandCandidate.length
    const consumed: string[] = []
    const nextToken = /\s*(\S+)/y
    for (;;) {
        nextToken.lastIndex = queryStart
        const token = nextToken.exec(afterPrefix)
        if (!token) break
        const child = childAt(targetCommand, token[1])
        if (!child) break
        targetCommand = child
        consumed.push(token[1])
        queryStart = nextToken.lastIndex
    }
    const commandPath = [commandCandidate, ...consumed].join(' ')
    const fullCommand = usedPrefix + commandPath
    const query = afterPrefix.slice(queryStart).trimStart()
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
        args: commandTokens(query),
        query,
        subcommand: targetCommand !== root ? targetCommand : undefined,
    }
}
