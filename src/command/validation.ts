import { isYabaiOption, validateOption, validateOptionAsync, ValidationError } from '../options.js'
import type { CommandMetadata, Option, SingletonBase, ValidationIssue, YabaiCommandScope, YabaiContext } from '../types/index.js'
import { bindArguments, parseFlags, type ParserPolicy } from '../utils/flags.js'
import type { SyntaxIssue } from '../utils/lexer.js'

const parsedInput = new WeakMap<object, { parsed: ReturnType<typeof parseFlags>; bound: ReturnType<typeof bindArguments> }>()

export function resetValidation(context: object): void {
    parsedInput.delete(context)
}

function syntaxIssues(issues: readonly SyntaxIssue[]): ValidationIssue[] {
    return issues.map(issue => ({ ...issue, path: issue.path ?? [issue.code === 'syntax' ? 'query' : issue.code === 'argument' ? 'args' : 'options'] }))
}

/** The first validation hook parses the authoritative raw query; all later hooks share its result. */
function getParsedInput(ctx: { query: string; args: string[]; command: { meta: { arguments: Map<string, Option>; options: Map<string, Option>; parserPolicy?: ParserPolicy } } }) {
    let input = parsedInput.get(ctx)
    if (!input) {
        const { options, arguments: args, parserPolicy } = ctx.command.meta
        const parsed = parseFlags(ctx.query, Object.fromEntries(options), Object.fromEntries(args), parserPolicy)
        assertValid(syntaxIssues(parsed.issues))
        const bound = bindArguments(parsed, args, parserPolicy?.rejectExtraArguments)
        assertValid(syntaxIssues(bound.issues))
        input = { parsed, bound }
        parsedInput.set(ctx, input)
        // Retain the raw query for argument-only commands with no flag syntax.
        if (options.size || Object.keys(parsed.named).length || parsed.restTokens.length !== parsed.rawTokenCount) ctx.query = parsed.rest.join(' ')
        ctx.args = [...parsed.rest]
    }
    return input
}

function fieldIssues(issues: readonly ValidationIssue[], kind: 'options' | 'args', name: string): ValidationIssue[] {
    return issues.map(issue => ({ ...issue, path: [kind, name, ...issue.path], message: `${kind === 'options' ? `--${name}` : name}: ${issue.message}` }))
}

function assertValid(issues: ValidationIssue[]): void {
    if (issues.length) throw new ValidationError(issues.map(issue => issue.message).join('\n'), issues)
}

export function createArgumentValidator<
    Scope extends YabaiCommandScope,
    Metadata extends CommandMetadata<YabaiCommandScope>,
    Singleton extends SingletonBase,
>(entries: [string, Option][]) {
    return async (ctx: YabaiContext<Scope, Metadata, Singleton>) => {
        const data: Record<string, unknown> = Object.create(null)
        const issues: ValidationIssue[] = []
        const { bound } = getParsedInput(ctx)
        for (const [name, option] of entries) {
            const value = bound.values[name]
            const result = option.async !== false && option.validateAsync ? await validateOptionAsync(option, value, { context: ctx }) : validateOption(option, value, { context: ctx })
            if (result.success) data[name] = result.value
            else issues.push(...fieldIssues(result.errors, 'args', name))
        }
        assertValid(issues)
        return { args: data }
    }
}

export function createOptionValidator<
    Scope extends YabaiCommandScope,
    Metadata extends CommandMetadata<YabaiCommandScope>,
    Singleton extends SingletonBase,
>(entries: [string, Option][]) {
    return async (ctx: YabaiContext<Scope, Metadata, Singleton>) => {
        const { parsed: { flags } } = getParsedInput(ctx)
        const data: Record<string, unknown> = Object.create(null)
        const issues: ValidationIssue[] = []
        for (const [name, option] of entries) {
            const result = option.async !== false && option.validateAsync ? await validateOptionAsync(option, flags[name], { context: ctx }) : validateOption(option, flags[name], { context: ctx })
            if (result.success) data[name] = result.value
            else issues.push(...fieldIssues(result.errors, 'options', name))
        }
        assertValid(issues)
        return { options: data }
    }
}

const UNSAFE = new Set(['__proto__', 'constructor', 'prototype'])

/** Reject ambiguous declarations before mutating a command or its hooks. */
export function assertSchemaEntries(kind: 'arguments' | 'options', existing: ReadonlyMap<string, Option>, entries: readonly [string, Option][]): void {
    const names = new Set(existing.keys())
    const aliases = new Set<string>()
    if (kind === 'options') for (const option of existing.values()) if (option.meta.alias) aliases.add(option.meta.alias)
    let terminal = kind === 'arguments' && [...existing.values()].some(option => option.type === 'array' || option.type === 'rest')
    for (const [name, option] of entries) {
        if (!/^[A-Za-z_][A-Za-z0-9_-]*$/.test(name) || UNSAFE.has(name) || (kind === 'arguments' && name in Array.prototype)) {
            throw new TypeError(`Invalid ${kind} field: ${name}`)
        }
        if (!isYabaiOption(option)) throw new TypeError(`Invalid schema for ${name}`)
        if (terminal) throw new TypeError('Variadic or rest argument must be the final positional declaration')
        if (kind === 'options' && option.type === 'rest') throw new TypeError('Rest schemas are positional arguments only')
        if (kind === 'arguments' && (option.type === 'array' || option.type === 'rest')) terminal = true
        if (names.has(name) || aliases.has(name)) throw new TypeError(`Duplicate ${kind} field or alias: ${name}`)
        names.add(name)
        const alias = kind === 'options' ? option.meta.alias : undefined
        if (alias && (!/^[A-Za-z][A-Za-z0-9_-]*$/.test(alias) || UNSAFE.has(alias))) throw new TypeError(`Invalid flag alias: ${alias}`)
        if (alias && alias !== name) {
            if (names.has(alias) || aliases.has(alias)) throw new TypeError(`Duplicate flag alias: ${alias}`)
            aliases.add(alias)
        }
    }
}
