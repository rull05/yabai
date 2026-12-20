import { validateOption, ValidationError } from '../options.js'
import type { CommandMetadata, Option, SingletonBase, YabaiCommandScope, YabaiContext } from '../types/index.js'
import { isYabaiOption } from '../utils/index.js'
import { parseFlags } from '../utils/flags.js'

const parsedFlags = new WeakMap<object, ReturnType<typeof parseFlags>>()

/** A fresh execution (including redirect) must not reuse a previous parse. */
export function resetValidation(context: object): void {
    parsedFlags.delete(context)
}

/** Build a validation hook for one fluent registration, preserving registration order. */
export function createArgumentValidator<
    Scope extends YabaiCommandScope,
    Metadata extends CommandMetadata<YabaiCommandScope>,
    Singleton extends SingletonBase,
>(entries: [string, Option<any>][]) {
    return (ctx: YabaiContext<Scope, Metadata, Singleton>) => {
        const data: Record<string, unknown> = {}
        const positions = Array.from(ctx.command.meta.arguments.keys())

        for (let i = 0; i < entries.length; i++) {
            const [name, option] = entries[i]
            const position = positions.indexOf(name)
            const rawValue = ctx.args[position]

            if (isYabaiOption(option)) {
                const validated = validateOption(option as any, rawValue, ctx as any, {
                    args: { position, value: rawValue },
                })
                if (validated.errors.length > 0) {
                    throw new ValidationError(validated.errors.map((e: any) => e.message).join('\n'))
                }
                if (validated.value !== undefined) data[name] = validated.value
                // @ts-ignore
            } else if (option && typeof (option as any).parse === 'function') {
                //  @ts-ignore
                data[name] = option.parse(rawValue)
            }
        }
        return { args: data }
    }
}

/** Build a validation hook for one fluent registration, preserving registration order. */
export function createOptionValidator<
    Scope extends YabaiCommandScope,
    Metadata extends CommandMetadata<YabaiCommandScope>,
    Singleton extends SingletonBase,
>(entries: [string, Option<any>][]) {
    return (ctx: YabaiContext<Scope, Metadata, Singleton>) => {
        let parsed = parsedFlags.get(ctx)
        if (!parsed) {
            parsed = parseFlags(ctx.query, Object.fromEntries(ctx.command.meta.options))
            parsedFlags.set(ctx, parsed)
        }
        const { flags, rest, errors } = parsed
        if (errors.length > 0) {
            throw new Error(`Flag parsing errors:\n${errors.join('\n')}`)
        }

        const validatedFlags: Record<string, unknown> = {}

        for (const [name, flag] of entries) {
            if (flags[name] !== undefined) {
                if (isYabaiOption(flag)) {
                    const raw = flags[name]
                    const validated = validateOption(flag as any, raw, ctx as any, {
                        asFlags: true,
                        args: { position: -1, value: typeof raw === 'string' ? raw : undefined },
                    })
                    if (validated?.errors.length > 0) {
                        const errorMsg = validated.errors.map((e) => e.message).join(', ')
                        throw new ValidationError(`Invalid value for --${name}: ${errorMsg}`)
                    }
                    if (validated && validated.value !== undefined) {
                        validatedFlags[name] = validated.value
                    }
                }
            } else if (flag.meta?.default !== undefined) {
                validatedFlags[name] = flag.meta.default
            } else if (flag.meta?.required) {
                throw new ValidationError(`Missing required flag --${name}`)
            }
        }
        // @ts-ignore
        ctx.query = rest.join(' ')
        // @ts-ignore
        ctx.args = [...rest]

        return { options: validatedFlags }
    }
}
