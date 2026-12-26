import type { Option } from '../types/index.js'
import { lexCommand, type CommandToken, type SyntaxIssue } from './lexer.js'

const NUMBER = /^-(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i
const BOOLEAN = /^(?:true|false|yes|no|1|0|on|off)$/i
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
export type FlagValue = string | boolean | string[]
export interface ParserPolicy {
    /** Scalar repeats are last-wins by default. */
    readonly duplicateScalars?: 'last' | 'error'
    /** Array flags consume consecutive values by default. */
    readonly arrayValues?: 'greedy' | 'single'
    /** Extra positional tokens remain accessible through ctx.args by default. */
    readonly rejectExtraArguments?: boolean
}
export function normalizeParserPolicy(policy: ParserPolicy): Readonly<ParserPolicy> {
    if (!policy || typeof policy !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(policy))) throw new TypeError('Invalid parser policy')
    const result: Record<string, unknown> = Object.create(null)
    for (const key of Reflect.ownKeys(policy)) {
        const descriptor = Object.getOwnPropertyDescriptor(policy, key)!
        if (typeof key !== 'string' || !('value' in descriptor)) throw new TypeError('Invalid parser policy field')
        const value = descriptor.value
        if (!(key === 'duplicateScalars' && (value === 'last' || value === 'error') || key === 'arrayValues' && (value === 'greedy' || value === 'single') || key === 'rejectExtraArguments' && typeof value === 'boolean')) throw new TypeError(`Invalid parser policy: ${key}`)
        result[key] = value
    }
    return Object.freeze(result)
}
export interface ParsedFlags {
    flags: Record<string, FlagValue>
    named: Record<string, FlagValue>
    rest: string[]
    restTokens: CommandToken[]
    rawTokenCount: number
    errors: string[]
    issues: SyntaxIssue[]
}
const flagLike = (token: CommandToken) => !token.literal && token.value.startsWith('-') && token.value.length > 1 && !NUMBER.test(token.value)
const own = (defs: Record<string, Option>, key: string) => Object.hasOwn(defs, key) && !UNSAFE_KEYS.has(key) ? defs[key] : undefined

function prepareAliases(flagDefinitions: Record<string, Option>) {
    const aliasMap = new Map<string, string>()
    const duplicates: string[] = []
    for (const [name, def] of Object.entries(flagDefinitions)) {
        const alias = def.meta.alias
        if (alias && alias !== name) {
            if (aliasMap.has(alias) || Object.hasOwn(flagDefinitions, alias)) duplicates.push(alias)
            else aliasMap.set(alias, name)
        }
    }
    return { aliasMap, duplicates }
}

/** Parse declared flags independently of validation. Repeated scalars use the last value; arrays accumulate. */
export function parseFlags(query: string, flagDefinitions: Record<string, Option>, argumentDefinitions: Record<string, Option> = {}, policy: ParserPolicy = {}): ParsedFlags {
    return parsePrepared(query, flagDefinitions, argumentDefinitions, policy, prepareAliases(flagDefinitions))
}

/** @internal The caller must check the schema snapshot before reuse. */
export function compileFlagParser(flagDefinitions: Record<string, Option>, argumentDefinitions: Record<string, Option>, policy: ParserPolicy = {}): (query: string) => ParsedFlags {
    const aliases = prepareAliases(flagDefinitions)
    return query => parsePrepared(query, flagDefinitions, argumentDefinitions, policy, aliases)
}

function parsePrepared(query: string, flagDefinitions: Record<string, Option>, argumentDefinitions: Record<string, Option>, policy: ParserPolicy, { aliasMap, duplicates }: ReturnType<typeof prepareAliases>): ParsedFlags {
    const { tokens, issues } = lexCommand(query)
    const flags: Record<string, FlagValue> = Object.create(null)
    const named: Record<string, FlagValue> = Object.create(null)
    const restTokens: CommandToken[] = []
    const error = (message: string, token?: CommandToken, field?: string, named = false) => {
        if (issues.length < 256) issues.push({ code: named ? 'argument' : 'flag', message, start: token?.start ?? 0, end: token?.end ?? 0, ...(field ? { path: [named ? 'args' : 'options', field] } : {}) })
    }
    for (const alias of duplicates) error(`Duplicate flag alias: ${alias}`)
    const resolve = (key: string) => aliasMap.get(key) ?? key
    const read = (def: Option, name: string, i: number, inline: string | undefined, token: CommandToken, implicit = false, named = false): [FlagValue | undefined, number] => {
        if (def.type === 'array') {
            const values: string[] = []
            if (inline !== undefined) values.push(inline)
            else if (!implicit) while (i + 1 < tokens.length && !flagLike(tokens[i + 1])) {
                values.push(tokens[++i].value)
                if (policy.arrayValues === 'single') break
            }
            if (!values.length) { error(`Missing value for --${name}`, token, name, named); return [undefined, i] }
            return [values, i]
        }
        if (inline !== undefined) return [inline, i]
        const next = tokens[i + 1]
        if (def.type === 'boolean') {
            if (!implicit && next && !next.literal && BOOLEAN.test(next.value)) return [next.value, i + 1]
            return [true, i]
        }
        if (!implicit && next && !flagLike(next)) return [next.value, i + 1]
        error(`Missing value for --${name}`, token, name, named)
        return [undefined, i]
    }
    const write = (key: string, i: number, inline: string | undefined, token: CommandToken, implicit = false, long = false): number => {
        const isNamed = long && key.startsWith('arg.')
        const name = isNamed ? key.slice(4) : resolve(key)
        const target = isNamed ? named : flags
        const defs = isNamed ? argumentDefinitions : flagDefinitions
        if (!name || UNSAFE_KEYS.has(name) || UNSAFE_KEYS.has(key)) { error(`Invalid flag: ${key.slice(0, 128)}`, token, name, isNamed); return i }
        const def = own(defs, name)
        if (!def) {
            // Exact definitions/aliases win over the no- prefix convention.
            const negated = long && !isNamed && key.startsWith('no-') ? resolve(key.slice(3)) : undefined
            if (negated && own(defs, negated)?.type === 'boolean') {
                if (inline !== undefined) error(`Negated boolean --${key} does not take a value`, token, negated)
                else if (policy.duplicateScalars === 'error' && Object.hasOwn(flags, negated)) error(`Duplicate flag: ${negated}`, token, negated)
                else flags[negated] = false
            } else error(`Unknown flag: ${key.slice(0, 128)}`, token, name.slice(0, 128), isNamed)
            return i
        }
        const [value, end] = read(def, name, i, inline, token, implicit, isNamed)
        if (value !== undefined) {
            if (Array.isArray(value)) {
                const previous = target[name]
                if (Array.isArray(previous)) for (const entry of value) previous.push(entry)
                else target[name] = value
            } else if ((isNamed || policy.duplicateScalars === 'error') && Object.hasOwn(target, name)) error(isNamed ? `Duplicate named argument: ${name}` : `Duplicate flag: ${name}`, token, name, isNamed)
            else target[name] = value
        }
        return end
    }
    if (!issues.length) for (let i = 0; i < tokens.length; i++) {
        const token = tokens[i], arg = token.value
        if (!flagLike(token)) { restTokens.push(token); continue }
        if (arg === '--') {
            restTokens.push(...tokens.slice(i + 1))
            break
        }
        const long = arg.startsWith('--')
        const body = arg.slice(long ? 2 : 1)
        const equals = body.indexOf('=')
        const keys = equals < 0 ? body : body.slice(0, equals)
        const inline = equals < 0 ? undefined : body.slice(equals + 1)
        if (!keys) { error(`Invalid flag: ${arg}`, token); continue }
        if (long || own(flagDefinitions, resolve(keys))) i = write(keys, i, inline, token, false, long)
        else if (keys.length > 64) error('Short flag cluster exceeds 64 characters', token)
        else for (let j = 0; j < keys.length; j++) {
            const last = j === keys.length - 1
            i = write(keys[j], i, last ? inline : undefined, token, !last)
        }
    }
    return { flags, named, rawTokenCount: tokens.length, rest: restTokens.map(token => token.value), restTokens, errors: issues.map(issue => issue.message), issues }
}

/** Bind positional fields once across composed validation hooks. Named fields reserve their own slots. */
export function bindArguments(parsed: ParsedFlags, definitions: Iterable<[string, Option]>, rejectExtra = false): { values: Record<string, FlagValue>; issues: SyntaxIssue[] } {
    const values: Record<string, FlagValue> = Object.create(null)
    let cursor = 0
    const issues: SyntaxIssue[] = []
    for (const [name, schema] of definitions) {
        if (Object.hasOwn(parsed.named, name)) { values[name] = parsed.named[name]; continue }
        if (cursor >= parsed.rest.length) continue
        if (schema.type === 'array' || schema.type === 'rest') {
            const remaining = parsed.rest.slice(cursor)
            values[name] = schema.type === 'rest' ? remaining.join(' ') : remaining
            cursor = parsed.rest.length
        } else values[name] = parsed.rest[cursor++]
    }
    if (rejectExtra && cursor < parsed.rest.length) issues.push({ code: 'argument', message: 'Unexpected positional arguments', start: parsed.restTokens[cursor].start, end: parsed.restTokens[parsed.restTokens.length - 1].end })
    return { values, issues }
}
