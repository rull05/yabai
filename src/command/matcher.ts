import type { AnyCommand, AnyYabaiMessage, YabaiCommandMatchResult } from '../types/index.js'
import { matchCommandHead } from './prefix.js'

const WHITESPACE_RE = /\s+/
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

    const parts = afterPrefix.trimEnd().split(WHITESPACE_RE)
    parts.shift()
    const { command: targetCommand, consumed } = matchSubcommands(root, parts, childAt)

    const commandPath = [commandCandidate, ...consumed].join(' ')
    const fullCommand = usedPrefix + commandPath
    // Track the actual consumed text, including repeated whitespace.
    let queryStart = 0
    for (let i = 0; i <= consumed.length; i++) {
        const token = /^\s*\S+/.exec(afterPrefix.slice(queryStart))
        queryStart += token?.[0].length ?? 0
    }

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
        args: parts,
        query: afterPrefix.slice(queryStart).trimStart(),
        subcommand: targetCommand !== root ? targetCommand : undefined,
    }
}

function matchSubcommands(
    cmd: AnyCommand,
    args: string[],
    childAt: ChildLookup,
): { command: AnyCommand; consumed: string[] } {
    let current = cmd
    const consumed: string[] = []
    let i = 0

    while (i < args.length) {
        const next = childAt(current, args[i]!)
        if (!next) break
        consumed.push(args[i]!)
        current = next
        i++
    }

    if (i > 0) args.splice(0, i)

    return { command: current, consumed }
}
