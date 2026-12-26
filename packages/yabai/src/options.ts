import { array, object, tuple, union, record, nullable, transform, transformAsync, json, custom, customAsync, standard, refineAsync, date, duration, intersect, rest } from './schema.js'
import type {
  Option, OptionConfig, OptionContext, OptionMetadata, Presence,
  SchemaOutput, ValidOption, ValidationIssue, YabaiSender, YabaiMessageKind,
} from './types/index.js'

export class ValidationError extends Error {
  readonly name = 'ValidationError'
  readonly code = 'VALIDATION_ERROR'
  readonly errors: readonly ValidationIssue[]
  readonly timestamp = new Date()

  constructor(message: string, errors: readonly ValidationIssue[] = Object.freeze([])) {
    super(message)
    this.errors = errors
  }
}

function invalid(code: string, message: string): never {
  throw new ValidationError(message, [{ code, message, path: [] }])
}

function finiteBound(value: number, integer = false): number {
  if (!Number.isFinite(value) || (integer && !Number.isSafeInteger(value))) {
    throw new RangeError(integer ? 'Bound must be a safe integer' : 'Bound must be finite')
  }
  return value
}

function lengthBound(value: number): number {
  if (!Number.isSafeInteger(value) || value < 0) throw new RangeError('Length must be a nonnegative safe integer')
  return value
}

function checkBounds(min: number, max: number): void {
  if (min > max) throw new RangeError('Minimum must not exceed maximum')
}

function stablePattern(pattern: RegExp): (value: string) => boolean {
  const re = new RegExp(pattern.source, pattern.flags)
  return value => { re.lastIndex = 0; return re.test(value) }
}

type Sender = YabaiSender<YabaiMessageKind>
type Kind = 'string' | 'integer' | 'float' | 'boolean' | 'literal' | 'url' | 'user'
type Rebind<K extends Kind, T, P extends Presence> =
  K extends 'string' ? StringOption<P> :
  K extends 'integer' ? IntegerOption<P> :
  K extends 'float' ? FloatOption<P> :
  K extends 'boolean' ? BooleanOption<P> :
  K extends 'literal' ? LiteralOption<Extract<T, string>, P> :
  K extends 'url' ? URLOption<P> : UserOption<P>

type Check<T> = (value: T) => boolean

/** Immutable schema. Only undefined denotes absence; null and empty text are input. */
export abstract class Schema<T, P extends Presence, K extends Kind> implements Option<T, P> {
  declare readonly '~Value': T
  declare readonly '~Presence': P
  readonly async = false
  readonly meta: OptionMetadata = Object.freeze({ required: false, presence: 'optional' })
  protected readonly checks: readonly { predicate: Check<T>; message: string }[] = Object.freeze([])
  protected readonly mapMessage: (message: string) => string = message => message

  protected constructor(readonly type: K) {}

  protected copy(patch: object): this {
    return Object.freeze(Object.assign(Object.create(Object.getPrototypeOf(this)), this, patch)) as this
  }

  private withPresence<Q extends Presence>(presence: Q, value?: T): Rebind<K, T, Q> {
    const { default: _, ...meta } = this.meta
    return this.copy({ meta: Object.freeze({ ...meta, presence, required: presence === 'required', ...(presence === 'default' ? { default: value } : {}) }) }) as unknown as Rebind<K, T, Q>
  }

  required(): Rebind<K, T, 'required'> { return this.withPresence('required') }
  optional(): Rebind<K, T, 'optional'> { return this.withPresence('optional') }
  default(value: K extends 'user' ? never : T): Rebind<K, T, 'default'> {
    if (this.type === 'user' || value === undefined) throw new TypeError('Schema does not support this default')
    return this.withPresence('default', value)
  }

  alias(alias: string): this {
    if (!/^[A-Za-z][A-Za-z0-9_-]*$/.test(alias) || ['constructor', 'prototype'].includes(alias)) throw new TypeError('Invalid flag alias')
    return this.copy({ meta: Object.freeze({ ...this.meta, alias }) })
  }

  description(description: string): this {
    return this.copy({ meta: Object.freeze({ ...this.meta, description }) })
  }

  error(mapMessage: (message: string) => string): this { return this.copy({ mapMessage }) }

  refine(predicate: Check<T>, message = 'Value failed refinement'): this {
    return this.copy({ checks: Object.freeze([...this.checks, Object.freeze({ predicate, message })]) })
  }

  protected missing(_context?: OptionContext): T | undefined { return undefined }
  protected abstract decode(value: unknown, context?: OptionContext): T

  safeParse(value: unknown, config?: OptionConfig): ValidOption<SchemaOutput<T, P>> {
    try {
      let decoded: T | undefined
      if (value === undefined && this.meta.presence === 'default') value = this.meta.default
      if (value === undefined) {
        decoded = this.missing(config?.context)
        if (decoded === undefined && this.meta.required) invalid('required', 'Value is required')
      } else {
        decoded = this.decode(value, config?.context)
      }
      if (decoded !== undefined) {
        for (const { predicate, message } of this.checks) {
          const result = predicate(decoded)
          if (result && typeof (result as unknown as PromiseLike<unknown>).then === 'function') { void Promise.resolve(result).catch(() => {}); throw new TypeError('Use t.refineAsync for asynchronous predicates') }
          if (result !== true) invalid('refinement', message)
        }
      }
      return { success: true, value: decoded as SchemaOutput<T, P>, errors: [] }
    } catch (error) {
      if (!(error instanceof ValidationError)) throw error
      const issues = error.errors.length ? error.errors : [{ code: 'invalid', message: error.message, path: [] }]
      const [first, ...rest] = issues.map(issue => ({ ...issue, message: this.mapMessage(issue.message) }))
      return { success: false, errors: [first!, ...rest] }
    }
  }

  validate(value: unknown, config?: OptionConfig): ValidOption<SchemaOutput<T, P>> { return this.safeParse(value, config) }
  async safeParseAsync(value: unknown, config?: OptionConfig): Promise<ValidOption<SchemaOutput<T, P>>> { return this.safeParse(value, config) }
  async validateAsync(value: unknown, config?: OptionConfig): Promise<ValidOption<SchemaOutput<T, P>>> { return this.safeParse(value, config) }
  async parseAsync(value: unknown, config?: OptionConfig): Promise<SchemaOutput<T, P>> { return this.parse(value, config) }

  parse(value: unknown, config?: OptionConfig): SchemaOutput<T, P> {
    const result = this.safeParse(value, config)
    if (!result.success) throw new ValidationError(result.errors.map(issue => issue.message).join('\n'), result.errors)
    return result.value
  }
}

export class StringOption<P extends Presence = 'optional'> extends Schema<string, P, 'string'> {
  protected readonly minLength = 0 as number
  protected readonly maxLength = Infinity as number
  protected readonly shouldTrim = false as boolean
  private constructor() { super('string') }
  static create(): StringOption { return freeze(new StringOption()) }
  min(n: number): this { n = lengthBound(n); checkBounds(n, this.maxLength); return this.copy({ minLength: n }) }
  max(n: number): this { n = lengthBound(n); checkBounds(this.minLength, n); return this.copy({ maxLength: n }) }
  length(n: number): this { n = lengthBound(n); return this.copy({ minLength: n, maxLength: n }) }
  nonempty(): this { return this.min(Math.max(1, this.minLength)) }
  trim(): this { return this.copy({ shouldTrim: true }) }
  pattern(pattern: RegExp, message = 'Value does not match pattern'): this { return this.refine(stablePattern(pattern), message) }
  protected decode(value: unknown): string {
    if (typeof value !== 'string') invalid('type', 'Value must be a string')
    const text = this.shouldTrim ? value.trim() : value
    if (text.length < this.minLength) invalid('min_length', `Value must be at least ${this.minLength} characters`)
    if (text.length > this.maxLength) invalid('max_length', `Value must be at most ${this.maxLength} characters`)
    return text
  }
}

const INTEGER = /^[+-]?\d+$/
const DECIMAL = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i

abstract class NumericOption<P extends Presence, K extends 'integer' | 'float'> extends Schema<number, P, K> {
  protected readonly minValue = -Infinity as number
  protected readonly maxValue = Infinity as number
  min(n: number): this { n = finiteBound(n, this.type === 'integer'); checkBounds(n, this.maxValue); return this.copy({ minValue: n }) }
  max(n: number): this { n = finiteBound(n, this.type === 'integer'); checkBounds(this.minValue, n); return this.copy({ maxValue: n }) }
  protected decode(value: unknown): number {
    const integer = this.type === 'integer'
    const number = typeof value === 'number' ? value : typeof value === 'string' && (integer ? INTEGER : DECIMAL).test(value.trim()) ? Number(value) : NaN
    if (integer ? !Number.isSafeInteger(number) : !Number.isFinite(number)) {
      invalid(integer ? 'integer' : 'number', integer ? 'Value must be a safe integer' : 'Value must be a finite decimal number')
    }
    if (number < this.minValue) invalid('min', `Value must be greater than or equal to ${this.minValue}`)
    if (number > this.maxValue) invalid('max', `Value must be less than or equal to ${this.maxValue}`)
    return number
  }
}

export class IntegerOption<P extends Presence = 'optional'> extends NumericOption<P, 'integer'> {
  private constructor() { super('integer') }
  static create(): IntegerOption { return freeze(new IntegerOption()) }
}
export class FloatOption<P extends Presence = 'optional'> extends NumericOption<P, 'float'> {
  private constructor() { super('float') }
  static create(): FloatOption { return freeze(new FloatOption()) }
}

export class LiteralOption<T extends string, P extends Presence = 'optional'> extends Schema<T, P, 'literal'> {
  private readonly values: readonly T[]
  private readonly contains: (value: string) => boolean
  static create<const V extends readonly [string, ...string[]]>(...values: V): LiteralOption<V[number]> {
    return freeze(new LiteralOption<V[number]>(...values))
  }
  private constructor(...values: T[]) {
    super('literal')
    if (!values.length || values.some(value => typeof value !== 'string')) throw new TypeError('Literal schema requires at least one string')
    const set = new Set<string>(values)
    this.values = Object.freeze([...new Set(values)])
    this.contains = value => set.has(value)
  }
  protected decode(value: unknown): T {
    if (typeof value !== 'string' || !this.contains(value)) invalid('literal', `Value must be one of: ${this.values.join(', ')}`)
    return value as T
  }
}

const TRUE = new Set(['true', 'yes', '1', 'on'])
const FALSE = new Set(['false', 'no', '0', 'off'])
export class BooleanOption<P extends Presence = 'optional'> extends Schema<boolean, P, 'boolean'> {
  private constructor() { super('boolean') }
  static create(): BooleanOption { return freeze(new BooleanOption()) }
  protected decode(value: unknown): boolean {
    if (typeof value === 'boolean') return value
    if (value === 1 || value === 0) return value === 1
    if (typeof value === 'string') {
      const text = value.trim().toLowerCase()
      if (TRUE.has(text)) return true
      if (FALSE.has(text)) return false
    }
    return invalid('boolean', 'Invalid boolean value; expected true/false, yes/no, 1/0, or on/off')
  }
}

export interface URLOptionConfig {
  readonly pattern?: RegExp
  readonly encode?: boolean
  readonly allowCredentials?: boolean
}
export class URLOption<P extends Presence = 'optional'> extends Schema<string, P, 'url'> {
  protected readonly allowedProtocols: readonly string[] = Object.freeze(['http:', 'https:'])
  protected readonly minLength = 0 as number
  protected readonly maxLength = Infinity as number
  protected readonly urlPattern?: (value: string) => boolean
  protected readonly encode: boolean
  protected readonly allowCredentials: boolean
  static create(config: URLOptionConfig = {}): URLOption { return freeze(new URLOption(config)) }
  private constructor(config: URLOptionConfig = {}) {
    super('url')
    this.urlPattern = config.pattern ? stablePattern(config.pattern) : undefined
    this.encode = config.encode ?? false
    this.allowCredentials = config.allowCredentials ?? false
  }
  protocols(protocols: readonly string[]): this {
    if (!protocols.length || protocols.some(p => !/^[a-z][a-z\d+.-]*:?$/i.test(p))) throw new TypeError('Expected at least one valid URL protocol')
    return this.copy({ allowedProtocols: Object.freeze([...new Set(protocols.map(p => p.toLowerCase().replace(/:$/, '') + ':'))]) })
  }
  min(n: number): this { n = lengthBound(n); checkBounds(n, this.maxLength); return this.copy({ minLength: n }) }
  max(n: number): this { n = lengthBound(n); checkBounds(this.minLength, n); return this.copy({ maxLength: n }) }
  protected decode(value: unknown): string {
    if (typeof value !== 'string') invalid('type', 'Value must be a URL string')
    const text = value.trim()
    if (text.length < this.minLength || text.length > this.maxLength) invalid('length', 'URL length is outside permitted bounds')
    if (/[\s\x00-\x1f\x7f]/u.test(text)) invalid('url', 'URL must not contain whitespace or control characters')
    let parsed: URL
    try { parsed = new URL(text) } catch { return invalid('url', 'Value must be a valid absolute URL') }
    if ((parsed.protocol === 'http:' || parsed.protocol === 'https:') && (!/^https?:\/\/[^/\\]/i.test(text) || text.includes('\\'))) invalid('url', 'HTTP URLs must include an explicit authority')
    if (!this.allowedProtocols.includes(parsed.protocol)) invalid('protocol', `URL protocol must be one of: ${this.allowedProtocols.join(', ')}`)
    if (!this.allowCredentials && (parsed.username || parsed.password)) invalid('credentials', 'URL credentials are not allowed')
    if (this.urlPattern && !this.urlPattern(text)) invalid('pattern', 'URL does not match pattern')
    if (!this.encode) return text
    try { return encodeURIComponent(text) } catch { return invalid('encoding', 'URL cannot be URI encoded') }
  }
}

export class UserOption<P extends Presence = 'optional'> extends Schema<Sender, P, 'user'> {
  protected readonly useContext = false as boolean
  private constructor() { super('user') }
  static create(): UserOption { return freeze(new UserOption()) }
  fromContext(): this { return this.copy({ useContext: true }) }
  protected missing(context?: OptionContext): Sender | undefined {
    return this.useContext ? context?.mentions[0] ?? context?.quoted?.sender : undefined
  }
  protected decode(value: unknown, context?: OptionContext): Sender {
    if (typeof value !== 'string' || !/^@\d+$/.test(value)) invalid('mention', 'Invalid user mention; expected @ followed by digits')
    if (!context) invalid('context', 'User validation requires message context')
    const id = value.slice(1)
    const user = context.mentions.find(mention => [mention.lid, mention.jid].some(jid => jid?.split('@')[0]?.split(':')[0] === id))
    if (!user) invalid('user_not_found', 'User not found in message mentions')
    return user
  }
}

export function validateOption<T, P extends Presence>(option: Option<T, P>, value: unknown, config?: OptionConfig): ValidOption<SchemaOutput<T, P>> {
  return option.validate(value, config)
}

export async function validateOptionAsync<T, P extends Presence>(option: Option<T, P>, value: unknown, config?: OptionConfig): Promise<ValidOption<SchemaOutput<T, P>>> {
  return option.async !== false && option.validateAsync ? option.validateAsync(value, config) : option.validate(value, config)
}

export function isYabaiOption(value: unknown): value is Option {
  if (!value || typeof value !== 'object') return false
  const candidate = value as Partial<Option>
  return typeof candidate.validate === 'function' && typeof candidate.type === 'string' &&
    (candidate.async !== true || typeof candidate.validateAsync === 'function') &&
    !!candidate.meta && ['optional', 'required', 'default'].includes(candidate.meta.presence)
}

/** Metadata-only introspection; never exposes defaults or callback functions. */
export interface SchemaDescription {
  readonly type: string
  readonly presence: Presence
  readonly async: boolean
  readonly alias?: string
  readonly description?: string
}
export function describeSchema(schema: Option): SchemaDescription {
  if (!isYabaiOption(schema)) throw new TypeError('Expected a Yabai schema')
  return Object.freeze({ type: schema.type, presence: schema.meta.presence, async: schema.async === true || (schema.async !== false && !!schema.validateAsync), ...(schema.meta.alias === undefined ? {} : { alias: schema.meta.alias }), ...(schema.meta.description === undefined ? {} : { description: schema.meta.description }) })
}

function freeze<S>(schema: S): S { return Object.freeze(schema) }

export const t = Object.freeze({
  array, variadic: array, rest, object, tuple, union, record, nullable, transform, transformAsync, json, custom, customAsync, standard, refineAsync, date, duration, intersect,
  user: UserOption.create,
  string: StringOption.create,
  int: IntegerOption.create,
  float: FloatOption.create,
  number: FloatOption.create,
  url: URLOption.create,
  literal: LiteralOption.create,
  boolean: BooleanOption.create,
})
