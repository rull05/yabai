import { rememberSchemaChildren, schemaChildren, type SchemaChildren } from './schema-tree.js'
import { ValidationError, isYabaiOption } from './options.js'
import type { InferOption, InferInput, OptionValue, Option, OptionConfig, OptionMetadata, Presence, SchemaOutput, ValidOption, ValidationIssue } from './types/options.js'

type Maybe<T> = T | Promise<T>
type Result<T> = ValidOption<T>
type Decoder<T> = (value: unknown, config?: OptionConfig) => Maybe<Result<T>>
type Shape = Readonly<Record<string, Option>>
type Input<O> = InferInput<O>
type Output<O> = InferOption<O>
type TupleInput<S extends readonly Option[]> = { -readonly [K in keyof S]: Input<S[K]> }
type TupleOutput<S extends readonly Option[]> = { -readonly [K in keyof S]: Output<S[K]> }
type OptionalKeys<S extends Shape> = { [K in keyof S]-?: undefined extends Input<S[K]> ? K : never }[keyof S]
export type ObjectInput<S extends Shape> = { -readonly [K in Exclude<keyof S, OptionalKeys<S>>]: Input<S[K]> } & { -readonly [K in OptionalKeys<S>]?: Input<S[K]> }
export type ObjectOutput<S extends Shape> = { -readonly [K in keyof S]: Output<S[K]> }
const unsafe = new Set(['__proto__', 'constructor', 'prototype'])
const MAX_ITEMS = 10000
const ok = <T>(value: T): Result<T> => ({ success: true, value, errors: [] })
const fail = (code: string, message: string, path: string[] = []): Result<never> => ({ success: false, errors: [{ code, message, path }] })
function failure(issues: ValidationIssue[]): Result<never> { return { success: false, errors: issues as [ValidationIssue, ...ValidationIssue[]] } }
function then<A, B>(value: Maybe<A>, fn: (value: A) => Maybe<B>): Maybe<B> { return value instanceof Promise ? value.then(fn) : fn(value) }
function isAsync(schema: Option): boolean { return schema.async === true || (schema.async !== false && typeof schema.validateAsync === 'function') }
function child(schema: Option, value: unknown, config?: OptionConfig): Maybe<Result<unknown>> { return isAsync(schema) ? schema.validateAsync!(value, config) : schema.validate(value, config) }
function syncPredicate<T>(predicate: (value: T) => boolean, value: T): boolean {
    const result = predicate(value)
    if (result && typeof (result as unknown as PromiseLike<unknown>).then === 'function') { void Promise.resolve(result).catch(() => {}); throw new TypeError('Use refineAsync for asynchronous predicates') }
    return result === true
}
function assertSchema(schema: unknown): asserts schema is Option { if (!isYabaiOption(schema)) throw new TypeError('Expected a Yabai schema') }
function plain(value: unknown): value is Record<string, unknown> { return !!value && typeof value === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(value)) }
function entries(value: unknown): [string, unknown][] | undefined {
    if (!plain(value)) return undefined
    const keys = Reflect.ownKeys(value)
    if (keys.length > MAX_ITEMS || keys.some(k => typeof k !== 'string' || unsafe.has(k))) return undefined
    const result: [string, unknown][] = []
    for (const key of keys as string[]) {
        const d = Object.getOwnPropertyDescriptor(value, key)!
        if (!('value' in d) || !d.enumerable) return undefined
        result.push([key, d.value])
    }
    return result
}
function collect(items: readonly [string, Option, unknown][], config?: OptionConfig): Maybe<Result<Record<string, unknown>>> {
    const data: Record<string, unknown> = Object.create(null)
    const issues: ValidationIssue[] = []
    let pending: Promise<void> | undefined
    for (const [key, schema, value] of items) {
        const run = () => then(child(schema, value, config), result => {
            if (result.success) data[key] = result.value
            else issues.push(...result.errors.map(issue => ({ ...issue, path: [key, ...issue.path] })))
        })
        if (pending) pending = pending.then(run)
        else { const next = run(); if (next instanceof Promise) pending = next }
    }
    const finish = () => issues.length ? failure(issues) : ok(data)
    return pending ? pending.then(finish) : finish()
}

// Module-private factory preserves the presence invariant; consumers use t factories.
let createStructured: <I, T, P extends Presence = 'optional'>(type: string, async: boolean, decoder: Decoder<T>, meta?: OptionMetadata, contextFallback?: boolean, children?: SchemaChildren) => StructuredOption<I, T, P>
/** Immutable structured schema. Async schemas must be parsed through the async API. */
export class StructuredOption<I, T, P extends Presence = 'optional'> implements Option<T, P> {
    declare readonly '~Input': I
    declare readonly '~Value': T
    declare readonly '~Presence': P
    readonly meta: OptionMetadata
    private constructor(readonly type: string, readonly async: boolean, private readonly decoder: Decoder<T>, meta: OptionMetadata = { required: false, presence: 'optional' }, readonly contextFallback = false, private readonly mapMessage?: (message: string) => string, children?: SchemaChildren) {
        this.meta = Object.freeze({ ...meta })
        rememberSchemaChildren(this, children)
        Object.freeze(this)
    }
    static { createStructured = (type, async, decoder, meta, fallback, children) => new StructuredOption(type, async, decoder, meta, fallback, undefined, children) }
    private presence<Q extends Presence>(presence: Q, value?: I): StructuredOption<I, T, Q> {
        const { default: _, ...meta } = this.meta
        return new StructuredOption(this.type, this.async, this.decoder, Object.freeze({ ...meta, presence, required: presence === 'required', ...(presence === 'default' ? { default: value } : {}) }), this.contextFallback, this.mapMessage, schemaChildren(this))
    }
    required(): StructuredOption<I, T, 'required'> { return this.presence('required') }
    optional(): StructuredOption<I, T, 'optional'> { return this.presence('optional') }
    default(value: Exclude<I, undefined>): StructuredOption<I, T, 'default'> { if (value === undefined) throw new TypeError('Default cannot be undefined'); return this.presence('default', value) }
    alias(alias: string): StructuredOption<I, T, P> {
        if (!/^[A-Za-z][A-Za-z0-9_-]*$/.test(alias) || unsafe.has(alias)) throw new TypeError('Invalid flag alias')
        return new StructuredOption(this.type, this.async, this.decoder, Object.freeze({ ...this.meta, alias }), this.contextFallback, this.mapMessage, schemaChildren(this))
    }
    description(description: string): StructuredOption<I, T, P> { return new StructuredOption(this.type, this.async, this.decoder, Object.freeze({ ...this.meta, description }), this.contextFallback, this.mapMessage, schemaChildren(this)) }
    refine(predicate: (value: T) => boolean, message = 'Value failed refinement'): StructuredOption<I, T, P> {
        return new StructuredOption(this.type, this.async, (value, config) => then(this.decoder(value, config), r => !r.success || (value === undefined && r.value === undefined) ? r : syncPredicate(predicate, r.value) ? r : fail('refinement', message)), this.meta, this.contextFallback, this.mapMessage, schemaChildren(this))
    }
    refineAsync(predicate: (value: T) => Maybe<boolean>, message = 'Value failed refinement'): StructuredOption<I, T, P> {
        return new StructuredOption(this.type, true, async (value, config) => { const r = await this.decoder(value, config); return !r.success || (value === undefined && r.value === undefined) ? r : await predicate(r.value) === true ? r : fail('refinement', message) }, this.meta, this.contextFallback, this.mapMessage, schemaChildren(this))
    }
    error(mapMessage: (message: string) => string): StructuredOption<I, T, P> {
        return new StructuredOption(this.type, this.async, this.decoder, this.meta, this.contextFallback, mapMessage, schemaChildren(this))
    }
    private evaluate(value: unknown, config?: OptionConfig): Maybe<Result<SchemaOutput<T, P>>> {
        if (value === undefined && this.meta.presence === 'default') value = this.meta.default
        if (value === undefined) {
            const missing = () => this.meta.required ? fail('required', 'Value is required') : ok(undefined as SchemaOutput<T, P>)
            if (!this.contextFallback) return missing()
            return then(this.decoder(undefined, config), result => {
                if ((result.success && result.value === undefined) || (!result.success && result.errors.every(issue => issue.code === 'required'))) return missing()
                return result as Result<SchemaOutput<T, P>>
            })
        }
        return this.decoder(value, config) as Maybe<Result<SchemaOutput<T, P>>>
    }
    private validationFailure(error: unknown): Result<never> {
        if (!(error instanceof ValidationError)) throw error
        return error.errors.length ? failure([...error.errors]) : fail('invalid', error.message)
    }
    private format(result: Result<SchemaOutput<T, P>>): Result<SchemaOutput<T, P>> {
        const map = this.mapMessage
        return result.success || !map ? result : failure(result.errors.map(issue => ({ ...issue, message: map(issue.message) })))
    }
    safeParse(value: unknown, config?: OptionConfig): Result<SchemaOutput<T, P>> {
        if (this.async) throw new TypeError('Asynchronous schema requires safeParseAsync or parseAsync')
        let result: Maybe<Result<SchemaOutput<T, P>>>
        try { result = this.evaluate(value, config) } catch (error) { result = this.validationFailure(error) }
        if (result instanceof Promise) { void result.catch(() => {}); throw new TypeError('Unexpected asynchronous decoder') }
        return this.format(result)
    }
    async safeParseAsync(value: unknown, config?: OptionConfig): Promise<Result<SchemaOutput<T, P>>> {
        let result: Result<SchemaOutput<T, P>>
        try { result = await this.evaluate(value, config) } catch (error) { result = this.validationFailure(error) }
        return this.format(result)
    }
    validate(value: unknown, config?: OptionConfig): Result<SchemaOutput<T, P>> { return this.safeParse(value, config) }
    validateAsync(value: unknown, config?: OptionConfig): Promise<Result<SchemaOutput<T, P>>> { return this.safeParseAsync(value, config) }
    parse(value: unknown, config?: OptionConfig): SchemaOutput<T, P> { return unwrap(this.safeParse(value, config)) }
    async parseAsync(value: unknown, config?: OptionConfig): Promise<SchemaOutput<T, P>> { return unwrap(await this.safeParseAsync(value, config)) }
}
function unwrap<T>(result: Result<T>): T { if (!result.success) throw new ValidationError(result.errors.map(x => x.message).join('\n'), result.errors); return result.value }

export function array<S extends Option>(item: S): StructuredOption<Input<S>[], Output<S>[]> {
    assertSchema(item)
    return createStructured('array', isAsync(item), (value, config) => {
        if (!Array.isArray(value) || value.length > MAX_ITEMS) return fail('array', 'Expected an array of at most 10000 items')
        const items: [string, Option, unknown][] = []
        for (let i = 0; i < value.length; i++) {
            const d = Object.getOwnPropertyDescriptor(value, String(i))
            if (!d || !('value' in d)) return fail('array', 'Sparse arrays and accessors are not supported', [String(i)])
            items.push([String(i), item, d.value])
        }
        return then(collect(items, config), r => r.success ? ok(Object.values(r.value) as Output<S>[]) : r)
    }, undefined, false, [['item', item]])
}
/** Consume remaining decoded positional tokens as a single string in command input. */
export function rest(): StructuredOption<string, string> {
    return createStructured('rest', false, value => typeof value === 'string' ? ok(value) : fail('string', 'Expected a string'))
}
export function tuple<const S extends readonly Option[]>(...schemas: S): StructuredOption<TupleInput<S>, TupleOutput<S>> {
    schemas.forEach(assertSchema)
    const shape = [...schemas]
    return createStructured('tuple', shape.some(isAsync), (value, config) => {
        if (!Array.isArray(value) || value.length !== shape.length) return fail('tuple', `Expected ${shape.length} items`)
        const items: [string, Option, unknown][] = []
        for (let i = 0; i < shape.length; i++) {
            const d = Object.getOwnPropertyDescriptor(value, String(i))
            if (!d || !('value' in d)) return fail('tuple', 'Sparse arrays and accessors are not supported', [String(i)])
            items.push([String(i), shape[i], d.value])
        }
        return then(collect(items, config), r => r.success ? ok(Object.values(r.value) as TupleOutput<S>) : r)
    }, undefined, false, shape.map((schema, i) => [String(i), schema]))
}
export function object<const S extends Shape>(shape: S): StructuredOption<ObjectInput<S>, ObjectOutput<S>> {
    const fields = entries(shape)
    if (!fields) throw new TypeError('Invalid object schema fields')
    const schemas = fields.map(([key, schema]) => { assertSchema(schema); return [key, schema] as const })
    const known = new Set(schemas.map(([key]) => key))
    return createStructured('object', schemas.some(([, s]) => isAsync(s)), (value, config) => {
        const values = entries(value)
        if (!values) return fail('object', 'Expected a plain object with safe own data fields')
        const extra = values.filter(([key]) => !known.has(key))
        if (extra.length) return failure(extra.map(([key]) => ({ code: 'unknown_key', message: `Unknown field: ${key}`, path: [key] })))
        const input = new Map(values)
        return then(collect(schemas.map(([key, schema]) => [key, schema, input.get(key)]), config), r => r.success ? ok(r.value as ObjectOutput<S>) : r)
    }, undefined, false, schemas)
}
export function record<S extends Option>(schema: S): StructuredOption<Record<string, Input<S>>, Record<string, Output<S>>> {
    assertSchema(schema)
    return createStructured('record', isAsync(schema), (value, config) => {
        const values = entries(value)
        if (!values) return fail('record', 'Expected a plain record with safe own data fields')
        return then(collect(values.map(([key, v]) => [key, schema, v]), config), r => r.success ? ok(r.value as Record<string, Output<S>>) : r)
    }, undefined, false, [['value', schema]])
}
export function union<const S extends readonly [Option, ...Option[]]>(...schemas: S): StructuredOption<Input<S[number]>, OptionValue<S[number]>> {
    if (!schemas.length || schemas.length > 64) throw new TypeError('Union requires 1–64 schemas')
    schemas.forEach(assertSchema)
    const choices = [...schemas]
    return createStructured('union', choices.some(isAsync), (value, config) => {
        const tryAt = (index: number): Maybe<Result<OptionValue<S[number]>>> => index === choices.length ? fail('union', 'Value did not match any union member') : then(child(choices[index], value, config), r => r.success ? ok(r.value as OptionValue<S[number]>) : tryAt(index + 1))
        return tryAt(0)
    }, undefined, false, choices.map((schema, i) => [String(i), schema]))
}
function contextFallback(schema: Option): boolean { return schema.meta.presence !== 'default' && (schema.type === 'user' || (schema instanceof StructuredOption && schema.contextFallback)) }
export function nullable<S extends Option>(schema: S): StructuredOption<Input<S> | null, OptionValue<S> | null, S['~Presence']> {
    assertSchema(schema)
    return createStructured('nullable', isAsync(schema), (value, config) => value === null ? ok(null) : child(schema, value, config) as Maybe<Result<OptionValue<S>>>, schema.meta, contextFallback(schema), [['input', schema]])
}
export function transform<S extends Option, T>(schema: S, fn: (value: OptionValue<S>) => T): StructuredOption<Input<S>, T, S['~Presence']> {
    assertSchema(schema)
    return createStructured('transform', isAsync(schema), (value, config) => then(child(schema, value, config), r => {
        if (!r.success) return r
        if (value === undefined && r.value === undefined) return ok(undefined as T)
        const output = fn(r.value as OptionValue<S>)
        if (output && typeof (output as unknown as PromiseLike<unknown>).then === 'function') { void Promise.resolve(output).catch(() => {}); throw new TypeError('Use transformAsync for asynchronous transforms') }
        return ok(output)
    }), schema.meta, contextFallback(schema), [['input', schema]])
}
export function transformAsync<S extends Option, T>(schema: S, fn: (value: OptionValue<S>) => Maybe<T>): StructuredOption<Input<S>, T, S['~Presence']> {
    assertSchema(schema)
    return createStructured('transform', true, async (value, config) => { const r = await child(schema, value, config); return r.success ? ok(value === undefined && r.value === undefined ? undefined as T : await fn(r.value as OptionValue<S>)) : r }, schema.meta, contextFallback(schema), [['input', schema]])
}
export function json<S extends Option>(schema: S): StructuredOption<string, OptionValue<S>, S['~Presence'] extends 'required' ? 'required' : 'optional'> {
    assertSchema(schema)
    return createStructured('json', isAsync(schema), (value, config) => {
        if (typeof value !== 'string' || value.length > 1_000_000) return fail('json', 'Expected JSON text of at most 1000000 characters')
        let parsed: unknown
        try { parsed = JSON.parse(value) } catch { return fail('json', 'Invalid JSON') }
        return child(schema, parsed, config) as Maybe<Result<OptionValue<S>>>
    }, Object.freeze({ required: schema.meta.required, presence: schema.meta.required ? 'required' : 'optional' }), false, [['input', schema]])
}
export function custom<I, T>(decoder: (value: unknown) => Result<T>): StructuredOption<I, T> { return createStructured('custom', false, decoder) }
export function customAsync<I, T>(decoder: (value: unknown) => Maybe<Result<T>>): StructuredOption<I, T> { return createStructured('custom', true, async value => decoder(value)) }
/** Structural Standard Schema v1 contract, no third-party dependency. */
export interface StandardSchema<I = unknown, O = I> {
    readonly '~standard': {
        readonly version: 1
        readonly vendor: string
        readonly types?: { readonly input: I; readonly output: O }
        readonly validate: (value: unknown) => Maybe<{ readonly value: O; readonly issues?: undefined } | { readonly issues: readonly { readonly message: string; readonly path?: readonly (PropertyKey | { readonly key: PropertyKey })[] }[] }>
    }
}
export function standard<I, O>(schema: StandardSchema<I, O>): StructuredOption<I, O> {
    const spec = schema?.['~standard']
    if (!spec || spec.version !== 1 || typeof spec.vendor !== 'string' || typeof spec.validate !== 'function') throw new TypeError('Expected Standard Schema v1')
    return createStructured('standard', true, async value => {
        const result = await spec.validate(value)
        if (result.issues) return result.issues.length ? failure(result.issues.map(issue => ({ code: 'standard', message: issue.message, path: (issue.path ?? []).map(part => String(typeof part === 'object' ? part.key : part)) }))) : fail('standard', 'External validation failed')
        return ok(result.value)
    })
}

/** Async refinement for any native or external schema, preserving its presence. */
export function refineAsync<S extends Option>(schema: S, predicate: (value: OptionValue<S>) => Maybe<boolean>, message = 'Value failed refinement'): StructuredOption<Input<S>, OptionValue<S>, S['~Presence']> {
    assertSchema(schema)
    return createStructured('refinement', true, async (value, config) => {
        const r = await child(schema, value, config)
        if (!r.success) return r
        const output = r.value as OptionValue<S>
        return value === undefined && output === undefined || await predicate(output) === true ? ok(output) : fail('refinement', message)
    }, schema.meta, contextFallback(schema), [['input', schema]])
}

/** Milliseconds or a nonnegative integer followed by ms/s/m/h/d/w. */
const units: Readonly<Record<string, number>> = Object.freeze({ ms: 1, s: 1000, m: 60000, h: 3600000, d: 86400000, w: 604800000 })
export function duration(): StructuredOption<number | string, number> {
    return createStructured('duration', false, value => {
        const match = typeof value === 'string' ? /^(\d+)(ms|s|m|h|d|w)$/.exec(value.trim()) : null
        const n = typeof value === 'number' ? value : match ? Number(match[1]) * units[match[2]] : NaN
        return Number.isSafeInteger(n) && n >= 0 ? ok(n) : fail('duration', 'Expected nonnegative safe milliseconds or an integer with ms, s, m, h, d or w')
    })
}

/** Strict calendar date or UTC ISO timestamp; does not silently roll invalid dates forward. */
export function date(): StructuredOption<string | Date, Date> {
    return createStructured('date', false, value => {
        if (value instanceof Date) { const n = Date.prototype.getTime.call(value); return Number.isFinite(n) ? ok(new Date(n)) : fail('date', 'Invalid date') }
        if (typeof value !== 'string') return fail('date', 'Expected an ISO date or UTC timestamp')
        const m = /^(\d{4}-\d{2}-\d{2})(?:T(\d{2}:\d{2}:\d{2})(?:\.(\d{1,3}))?Z)?$/.exec(value)
        if (!m) return fail('date', 'Expected YYYY-MM-DD or a UTC ISO timestamp')
        const canonical = `${m[1]}T${m[2] ?? '00:00:00'}.${(m[3] ?? '').padEnd(3, '0')}Z`
        const d = new Date(canonical)
        return Number.isFinite(d.getTime()) && d.toISOString() === canonical ? ok(d) : fail('date', 'Invalid calendar date or time')
    })
}

type IntersectInput<S extends readonly Option[]> = S extends readonly [infer A extends Option, ...infer B extends readonly Option[]] ? Input<A> & IntersectInput<B> : unknown
type IntersectOutput<S extends readonly Option[]> = S extends readonly [infer A extends Option, ...infer B extends readonly Option[]] ? OptionValue<A> & IntersectOutput<B> : unknown
// Both validators consume the original input. Merge only compatible data outputs.
function mergeOutputs(a: unknown, b: unknown, depth = 0): Result<unknown> {
    if (Object.is(a, b)) return ok(a)
    if (depth >= 64) return fail('intersection', 'Intersection output exceeds merge depth')
    if (a instanceof Date && b instanceof Date && Date.prototype.getTime.call(a) === Date.prototype.getTime.call(b)) return ok(new Date(Date.prototype.getTime.call(a)))
    if (Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.length <= MAX_ITEMS) {
        const result: unknown[] = []
        for (let i = 0; i < a.length; i++) {
            const x = Object.getOwnPropertyDescriptor(a, String(i)), y = Object.getOwnPropertyDescriptor(b, String(i))
            if (!x || !y || !('value' in x) || !('value' in y)) return fail('intersection', 'Invalid array output', [String(i)])
            const merged = mergeOutputs(x.value, y.value, depth + 1)
            if (!merged.success) return failure(merged.errors.map(issue => ({ ...issue, path: [String(i), ...issue.path] })))
            result.push(merged.value)
        }
        return ok(result)
    }
    const left = entries(a), right = entries(b)
    if (left && right) {
        const result: Record<string, unknown> = Object.assign(Object.create(null), Object.fromEntries(left))
        for (const [key, value] of right) {
            if (!Object.hasOwn(result, key)) { result[key] = value; continue }
            const merged = mergeOutputs(result[key], value, depth + 1)
            if (!merged.success) return failure(merged.errors.map(issue => ({ ...issue, path: [key, ...issue.path] })))
            result[key] = merged.value
        }
        return ok(result)
    }
    return fail('intersection', 'Schema outputs are incompatible')
}
export function intersect<const S extends readonly [Option, Option, ...Option[]]>(...schemas: S): StructuredOption<IntersectInput<S>, IntersectOutput<S>> {
    if (schemas.length < 2 || schemas.length > 64) throw new TypeError('Intersection requires 2–64 schemas')
    schemas.forEach(assertSchema)
    const members = [...schemas]
    return createStructured('intersection', members.some(isAsync), (value, config) => {
        let result = child(members[0], value, config)
        for (const schema of members.slice(1)) result = then(result, current => !current.success ? current : then(child(schema, value, config), next => next.success ? mergeOutputs(current.value, next.value) : next))
        return result as Maybe<Result<IntersectOutput<S>>>
    }, undefined, false, members.map((schema, i) => [String(i), schema]))
}
