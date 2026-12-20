import {
  AnyYabaiContext,
  YabaiCommandScope,
  YabaiContext,
  YabaiMessageKind,
  YabaiSender,
  ValidOption,
  Option,
  OptionMetadata,
  OptionConfig,
} from './types/index.js'

export class ValidationError extends Error {
  public readonly name: string = 'ValidationError'
  public readonly code: string
  public readonly errors: any[]
  public readonly timestamp: Date

  constructor(
    message: string,
    options: {
      code?: string
      errors?: any
      details?: any
      cause?: Error
    } = {},
  ) {
    super(message)

    this.code = options.code || 'VALIDATION_ERROR'
    this.errors = options.errors || []
    this.timestamp = new Date()

    Object.setPrototypeOf(this, ValidationError.prototype)

    if (Error.captureStackTrace) {
      Error.captureStackTrace(this, ValidationError)
    }

    if (options.cause && this.cause === undefined) {
      Object.defineProperty(this, 'cause', {
        value: options.cause,
        writable: true,
        configurable: true,
      })
    }
  }
}


type Validator<T> = (value: unknown, opts?: OptionConfig) => ValidOption<T>
type ContextValidator<T> = (ctx: any, opts?: OptionConfig) => ValidOption<T>

const identityMessage = (msg: string) => msg


abstract class CompiledOption<T> {
  name: string = ''
  meta: OptionMetadata = {
    required: false,
  }
  setMessage: (msg: string) => string = identityMessage
  protected __required: boolean = false
  abstract type: string
  abstract '~Value': T

  private _compiled: Validator<T> | null = null

  /** Called once (lazily) to turn the current schema state into a fast validator. */
  protected abstract compile(): Validator<T>

  /** Schema mutated — drop the cached compiled validator so it rebuilds next call. */
  protected invalidate(): void {
    this._compiled = null
  }

  validate(value: unknown, opts?: OptionConfig): ValidOption<T> {
    if (!this._compiled) this._compiled = this.compile()
    return this._compiled(value == null && this.meta.default !== undefined ? this.meta.default : value, opts)
  }

  required(this: this): this & { required: true } {
    this.__required = true
    this.meta.required = true
    this.invalidate()
    return this as this & { required: true }
  }

  error(set: (baseMessage: string) => string): this {
    this.setMessage = set
    this.invalidate()
    return this
  }

  alias(alias: string): this {
    this.meta.alias = alias
    return this
  }

  description(desc: string): this {
    this.meta.description = desc
    return this
  }

  default(value: T): this {
    this.meta.default = value
    return this
  }
}

/* ---------- LiteralOption ---------- */

export class LiteralOption<const T extends readonly string[]> extends CompiledOption<T[number]> {
  public readonly type = 'literal'
  '~Value' = null as unknown as T[number]

  private values: T

  constructor(...values: T) {
    super()
    this.values = values
  }

  protected compile(): Validator<T[number]> {
    const valueSet = new Set(this.values)
    const valuesList = this.values.join(', ')
    const required = this.__required
    const setError = (msg: string) => new ValidationError(this.setMessage(msg))

    return (value: unknown) => {
      if (value === undefined || value === null || value === '') {
        if (required) return { errors: [setError('Value is required')] }
        return { value: undefined, errors: [] }
      }

      if (typeof value !== 'string') {
        return { errors: [setError('Value must be a string')] }
      }

      if (!valueSet.has(value)) {
        return { errors: [setError(`Value must be one of: ${valuesList}`)] }
      }

      return { value: value as T[number], errors: [] }
    }
  }
}

/* ---------- StringOption ---------- */

export class StringOption extends CompiledOption<string> {
  public readonly type = 'string'
  '~Value' = null as unknown as string

  private maxLength: number = Infinity
  private minLength: number = 0

  max(n: number): this {
    this.maxLength = n
    this.invalidate()
    return this
  }

  min(n: number): this {
    this.minLength = n
    this.invalidate()
    return this
  }

  protected compile(): Validator<string> {
    const { maxLength, minLength, __required: required } = this
    const setError = (msg: string) => new ValidationError(this.setMessage(msg))

    return (value: unknown) => {
      if (value === undefined || value === null || value === '') {
        if (required) return { errors: [setError('Value is required')] }
        return { value: undefined, errors: [] }
      }

      if (typeof value !== 'string') {
        return { errors: [setError('Value must be a string')] }
      }

      const errors: Error[] = []
      const len = value.length

      if (len > maxLength) {
        errors.push(setError(`Value must be less than or equal to ${maxLength} characters`))
      }
      if (len < minLength) {
        errors.push(setError(`Value must be greater than or equal to ${minLength} characters`))
      }

      return { value, errors }
    }
  }
}

/* ---------- IntegerOption ---------- */

const INTEGER_RE = /^[-+]?\d+$/

export class IntegerOption extends CompiledOption<number> {
  public readonly type = 'integer'
  '~Value' = null as unknown as number

  private minValue: number = -Infinity
  private maxValue: number = Infinity

  min(n: number): this {
    this.minValue = Math.floor(n)
    this.invalidate()
    return this
  }

  max(n: number): this {
    this.maxValue = Math.floor(n)
    this.invalidate()
    return this
  }

  protected compile(): Validator<number> {
    const { minValue, maxValue, __required: required } = this
    const setError = (msg: string) => new ValidationError(this.setMessage(msg))

    return (value: unknown) => {
      if (value === undefined || value === null || value === '') {
        if (required) return { errors: [setError('Value is required')] }
        return { value: undefined, errors: [] }
      }

      let parsed: number

      if (typeof value === 'number') {
        if (!Number.isInteger(value)) {
          return { errors: [setError('Value must be an integer')] }
        }
        parsed = value
      } else if (typeof value === 'string') {
        const s = value.trim()
        if (!INTEGER_RE.test(s)) {
          return { errors: [setError('Value must be an integer (or integer string)')] }
        }
        parsed = parseInt(s, 10)
      } else {
        return { errors: [setError('Value must be an integer (number or integer string)')] }
      }

      const errors: Error[] = []
      if (parsed < minValue) {
        errors.push(setError(`Value must be greater than or equal to ${minValue}`))
      }
      if (parsed > maxValue) {
        errors.push(setError(`Value must be less than or equal to ${maxValue}`))
      }

      return { value: parsed, errors }
    }
  }
}

/* ---------- FloatOption ---------- */

export class FloatOption extends CompiledOption<number> {
  public readonly type = 'float'
  '~Value' = null as unknown as number

  private minValue: number = -Infinity
  private maxValue: number = Infinity

  min(n: number): this {
    this.minValue = n
    this.invalidate()
    return this
  }

  max(n: number): this {
    this.maxValue = n
    this.invalidate()
    return this
  }

  protected compile(): Validator<number> {
    const { minValue, maxValue, __required: required } = this
    const setError = (msg: string) => new ValidationError(this.setMessage(msg))

    return (value: unknown) => {
      if (value === undefined || value === null || value === '') {
        if (required) return { errors: [setError('Value is required')] }
        return { value: undefined, errors: [] }
      }

      let parsed: number

      if (typeof value === 'number') {
        if (!Number.isFinite(value)) {
          return { errors: [setError('Value must be a finite number')] }
        }
        parsed = value
      } else if (typeof value === 'string') {
        const s = value.trim()
        if (s === '') {
          return { errors: [setError('Value must be a numeric string or number')] }
        }
        parsed = Number(s)
        if (Number.isNaN(parsed) || !Number.isFinite(parsed)) {
          return { errors: [setError('Value must be a finite number')] }
        }
      } else {
        return { errors: [setError('Value must be a number or numeric string')] }
      }

      const errors: Error[] = []
      if (parsed < minValue) {
        errors.push(setError(`Value must be greater than or equal to ${minValue}`))
      }
      if (parsed > maxValue) {
        errors.push(setError(`Value must be less than or equal to ${maxValue}`))
      }

      return { value: parsed, errors }
    }
  }
}

/* ---------- URLOption ---------- */

type URLOptionConfig = {
  pattern?: RegExp
  encode: boolean
}

export class URLOption extends CompiledOption<string> {
  public readonly type = 'url'
  '~Value' = null as unknown as string

  private allowedProtocols?: string[]
  private maxLength: number = Infinity
  private minLength: number = 0
  private config: URLOptionConfig

  constructor(config: Partial<URLOptionConfig> = {}) {
    super()
    this.config = {
      pattern: config.pattern ?? undefined,
      encode: config.encode ?? false,
    }
  }

  protocols(protocols: string[]): this {
    this.allowedProtocols = protocols.map((p) => (p.endsWith(':') ? p : p + ':'))
    this.invalidate()
    return this
  }

  max(n: number): this {
    this.maxLength = n
    this.invalidate()
    return this
  }

  min(n: number): this {
    this.minLength = n
    this.invalidate()
    return this
  }

  protected compile(): Validator<string> {
    const { maxLength, minLength, config, __required: required, allowedProtocols } = this
    const allowedProtocolSet = allowedProtocols?.length ? new Set(allowedProtocols) : undefined
    const setError = (msg: string) => new ValidationError(this.setMessage(msg))

    return (value: unknown) => {
      if (value === undefined || value === null || value === '') {
        if (required) return { errors: [setError('Value is required')] }
        return { value: undefined, errors: [] }
      }

      if (typeof value !== 'string') {
        return { errors: [setError('Value must be a string containing a URL')] }
      }

      const errors: Error[] = []
      let s = value.trim()

      if (s.length < minLength) {
        errors.push(setError(`URL must be at least ${minLength} characters`))
      }
      if (s.length > maxLength) {
        errors.push(setError(`URL must be at most ${maxLength} characters`))
      }

      let parsed: URL
      try {
        parsed = new URL(s)
      } catch (e) {
        errors.push(setError('Value must be a valid absolute URL'))
        return { errors }
      }

      if (config.pattern && !config.pattern.test(s)) {
        errors.push(setError('URL must be a valid'))
      }

      if (allowedProtocolSet && !allowedProtocolSet.has(parsed.protocol)) {
        errors.push(setError(`URL protocol must be one of: ${allowedProtocols!.join(', ')}`))
      }

      if (config.encode) {
        s = encodeURIComponent(s)
      }

      return { value: s, errors }
    }
  }
}

/* ---------- UserOption ---------- */

export class UserOption extends CompiledOption<YabaiSender<any>> {
  public readonly type = 'user'
  '~Value' = null as unknown as YabaiSender<any>

  private _compiledCtx: ContextValidator<any> | null = null

  private compileCtx(): ContextValidator<any> {
    const required = this.__required
    const setError = (msg: string) => new ValidationError(this.setMessage(msg))

    return (ctx: AnyYabaiContext, opts?: OptionConfig) => {
      if (opts?.args) {
        const raw = opts.args.value
        const userId = raw && raw.startsWith('@') ? raw.slice(1) : null

        if (!userId) {
          if (required) return { errors: [setError('Invalid user mention')] }
          return { value: undefined, errors: [] }
        }

        const user = ctx.mentions.find((m: any) => m.id.split('@')[0] === userId)
        if (!user) return { errors: [setError('User not found')] }
        return { value: user, errors: [] }
      }

      const user = ctx.mentions[0] ?? ctx.quoted?.sender ?? null
      if (!user) {
        if (required) return { errors: [setError('User not found')] }
        return { value: undefined, errors: [] }
      }
      return { value: user, errors: [] }
    }
  }

  protected invalidate(): void {
    super.invalidate()
    this._compiledCtx = null
  }

  protected compile(): Validator<YabaiSender<any>> {
    return (ctx: unknown, opts?: OptionConfig) => this.validate(ctx as any, opts) as any
  }

  validate<C extends AnyYabaiContext>(
    ctx: C,
    opts?: OptionConfig,
  ): ValidOption<
    C extends YabaiContext<YabaiMessageKind<infer S>> ? YabaiSender<YabaiMessageKind<S>> : never
  > {
    if (!this._compiledCtx) this._compiledCtx = this.compileCtx()
    return this._compiledCtx(ctx, opts)
  }
}

/* ---------- BooleanOption ---------- */

const TRUE_STRINGS = new Set(['true', 'yes', '1', 'on'])
const FALSE_STRINGS = new Set(['false', 'no', '0', 'off'])

export class BooleanOption extends CompiledOption<boolean> {
  public readonly type = 'boolean'
  '~Value' = null as unknown as boolean

  protected compile(): Validator<boolean> {
    const required = this.__required
    const setError = (msg: string) => new ValidationError(this.setMessage(msg))

    return (value: unknown, opts?: OptionConfig) => {
      if (value === undefined || value === null) {
        if (required) return { errors: [setError('Flag is required')] }
        return { value: false, errors: [] }
      }

      if (typeof value === 'string') {
        const normalized = value.toLowerCase().trim()

        if (normalized === '' && opts?.asFlags) return { value: true, errors: [] }
        if (TRUE_STRINGS.has(normalized)) return { value: true, errors: [] }
        if (FALSE_STRINGS.has(normalized)) return { value: false, errors: [] }

        return {
          errors: [
            setError(
              `Invalid boolean value: "${value}". Must be true/false, yes/no, 1/0, or on/off`,
            ),
          ],
        }
      }

      if (typeof value === 'boolean') {
        return { value, errors: [] }
      }

      if (typeof value === 'number') {
        if (value === 1) return { value: true, errors: [] }
        if (value === 0) return { value: false, errors: [] }
        return {
          errors: [setError(`Invalid boolean number: ${value}. Must be 1 (true) or 0 (false)`)],
        }
      }

      return {
        errors: [
          setError(`Invalid boolean type: ${typeof value}. Must be boolean, string, or number`),
        ],
      }
    }
  }
}

/* ---------- validateOption overloads ---------- */

export function validateOption(
  option: StringOption,
  value: unknown,
  ctx: AnyYabaiContext,
  options?: OptionConfig,
): ValidOption<string>
export function validateOption(
  option: URLOption,
  value: unknown,
  ctx: AnyYabaiContext,
  options?: OptionConfig,
): ValidOption<string>
export function validateOption(
  option: IntegerOption,
  value: unknown,
  ctx: AnyYabaiContext,
  options?: OptionConfig,
): ValidOption<number>
export function validateOption(
  option: FloatOption,
  value: unknown,
  ctx: AnyYabaiContext,
  options?: OptionConfig,
): ValidOption<number>

export function validateOption<Scope extends YabaiCommandScope>(
  option: UserOption,
  ctx: YabaiContext<Scope>,
  options?: OptionConfig,
): ValidOption<YabaiSender<YabaiMessageKind<Scope>>>

export function validateOption(
  option: BooleanOption,
  ctx: AnyYabaiContext,
  options?: OptionConfig,
): ValidOption<boolean>

export function validateOption(...args: any[]): ValidOption<any> {
  const [option, value, ctx, options] = args as [Option<any>, any, any, OptionConfig?]

  if (option instanceof UserOption) {
    return args.length >= 4 ? option.validate(ctx, options) : option.validate(value, ctx)
  }
  if (option instanceof BooleanOption && args.length < 4) {
    // The public three-argument overload accepts a value or context with args metadata.
    return option.validate(ctx?.args ? ctx.args.value : value, ctx)
  }
  return option.validate(value, options)
}

export const t = {
  user: () => new UserOption(),
  string: () => new StringOption(),
  int: () => new IntegerOption(),
  float: () => new FloatOption(),
  url: (config: Partial<URLOptionConfig> = {}) => new URLOption(config),
  literal<const T extends readonly string[]>(...values: T) {
    return new LiteralOption(...values)
  },
  boolean: () => new BooleanOption(),
}