import { isYabaiOption, validateOption, validateOptionAsync, ValidationError } from '../options.js'
import type { CommandMetadata, Option, SingletonBase, ValidationIssue, YabaiCommandScope, YabaiContext } from '../types/index.js'
import { parseFlags } from '../utils/flags.js'

const parsedFlags = new WeakMap<object, ReturnType<typeof parseFlags>>()
const positional = new WeakMap<object, readonly string[]>()

export function resetValidation(context: object): void {
    parsedFlags.delete(context)
    positional.delete(context)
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
        const positions = Array.from(ctx.command.meta.arguments.keys())
        let raw = positional.get(ctx)
        if (!raw) {
            raw = [...ctx.args]
            positional.set(ctx, raw)
        }
        for (const [name, option] of entries) {
            const result = option.async !== false && option.validateAsync ? await validateOptionAsync(option, raw[positions.indexOf(name)], { context: ctx }) : validateOption(option, raw[positions.indexOf(name)], { context: ctx })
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
        let parsed = parsedFlags.get(ctx)
        if (!parsed) {
            parsed = parseFlags(ctx.query, Object.fromEntries(ctx.command.meta.options))
            parsedFlags.set(ctx, parsed)
        }
        const { flags, rest, errors } = parsed
        if (errors.length) throw new ValidationError(`Flag parsing errors:\n${errors.join('\n')}`, errors.map(message => ({ code: 'flag', message, path: ['options'] })))

        const data: Record<string, unknown> = Object.create(null)
        const issues: ValidationIssue[] = []
        for (const [name, option] of entries) {
            const result = option.async !== false && option.validateAsync ? await validateOptionAsync(option, flags[name], { context: ctx }) : validateOption(option, flags[name], { context: ctx })
            if (result.success) data[name] = result.value
            else issues.push(...fieldIssues(result.errors, 'options', name))
        }
        assertValid(issues)
        Object.assign(ctx, { query: rest.join(' '), args: [...rest] })
        return { options: data }
    }
}

const UNSAFE = new Set(['__proto__', 'constructor', 'prototype'])

/** Reject ambiguous declarations before mutating a command or its hooks. */
export function assertSchemaEntries(kind: 'arguments' | 'options', existing: ReadonlyMap<string, Option>, entries: readonly [string, Option][]): void {
    const names = new Set(existing.keys())
    const aliases = new Set<string>()
    if (kind === 'options') for (const option of existing.values()) if (option.meta.alias) aliases.add(option.meta.alias)
    for (const [name, option] of entries) {
        if (!/^[A-Za-z_][A-Za-z0-9_-]*$/.test(name) || UNSAFE.has(name) || (kind === 'arguments' && name in Array.prototype)) {
            throw new TypeError(`Invalid ${kind} field: ${name}`)
        }
        if (!isYabaiOption(option)) throw new TypeError(`Invalid schema for ${name}`)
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
