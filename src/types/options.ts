import type { AnyYabaiContext, YabaiCommandScope } from './yabai.js'

export type Presence = 'optional' | 'required' | 'default'
export type SchemaOutput<T, P extends Presence> = P extends 'optional' ? T | undefined : T
export type OptionValue<O> = O extends { readonly '~Value': infer V } ? V : never
export type InferOption<O> = O extends { readonly '~Presence': infer P extends Presence }
  ? SchemaOutput<OptionValue<O>, P> : never

// User references can be private senders even in a group (non-participant mentions).
/** Accepted input before coercion; required/defaulted output is tracked separately. */
type BaseInput<O> = O extends { readonly '~Input': infer I } ? I : O extends { type: 'integer' | 'float' } ? number | string : O extends { type: 'boolean' } ? boolean | string | 0 | 1 : O extends { type: 'user' } ? string : OptionValue<O>
export type InferInput<O> = O extends { readonly '~Presence': infer P extends Presence }
  ? P extends 'required' ? Exclude<BaseInput<O>, undefined> : BaseInput<O> | undefined
  : never

export type OptionResultForScope<_Scope extends YabaiCommandScope, O> = InferOption<O>
export type InferOptions<Scope extends YabaiCommandScope, T extends Record<string, unknown>> = {
  -readonly [K in keyof T]: OptionResultForScope<Scope, T[K]>
}

export type OptionContext = Pick<AnyYabaiContext, 'mentions' | 'quoted'>
export interface OptionConfig {
  readonly context?: OptionContext
}

export interface OptionMetadata {
  readonly alias?: string
  readonly default?: unknown
  readonly description?: string
  readonly required: boolean
  readonly presence: Presence
}

export interface ValidationIssue {
  readonly code: string
  readonly message: string
  readonly path: readonly string[]
  /** Optional UTF-16 query range for parser diagnostics. */
  readonly start?: number
  readonly end?: number
}

export type ValidOption<T> =
  | { readonly success: true; readonly value: T; readonly errors: readonly [] }
  | { readonly success: false; readonly value?: never; readonly errors: readonly [ValidationIssue, ...ValidationIssue[]] }

export interface Option<T = unknown, P extends Presence = Presence> {
  readonly '~Value': T
  readonly '~Presence': P
  readonly type: string
  readonly meta: OptionMetadata
  readonly async?: boolean
  validateAsync?(value: unknown, config?: OptionConfig): Promise<ValidOption<SchemaOutput<T, P>>>
  validate(value: unknown, config?: OptionConfig): ValidOption<SchemaOutput<T, P>>
}

export type ModelRegistry = Record<string, Option>
export type ModelReference<M extends ModelRegistry> = Option | Extract<keyof M, string>
type ResolveModel<M extends ModelRegistry, R> = R extends keyof M ? M[R] : R
export type ResolveModels<M extends ModelRegistry, D extends Record<string, unknown>> = {
  [K in keyof D]: ResolveModel<M, D[K]>
}
