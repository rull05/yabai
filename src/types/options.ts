import { UserOption } from '../index.js'

import {
  AnyYabaiContext,
  YabaiCommandScope,
  YabaiMessageKind,
  YabaiSender,
} from './yabai.js'

export type OptionValue<O> = O extends { '~Value': infer V } ? V : never

export type OptionResultForScope<
  Scope extends YabaiCommandScope,
  O,
> = O extends UserOption
  ?
      | YabaiSender<YabaiMessageKind<Scope>>
      | (O extends { required: true } ? never : undefined)
  : O extends { required: true }
    ? OptionValue<O>
    : OptionValue<O> | undefined

export type InferOptions<
  Scope extends YabaiCommandScope,
  T extends Record<string, unknown>,
> = {
  [K in keyof T]: OptionResultForScope<Scope, T[K]>
}

export interface OptionConfig {
  asFlags?: boolean
  args?: {
    position: number
    value?: string
  }
}

export interface Option<C extends AnyYabaiContext> {
  '~Value': unknown
  meta: OptionMetadata
  validate(ctx: C, opts?: OptionConfig): ValidOption<any>
}

export interface OptionMetadata {
  alias?: string
  default?: any
  description?: string
  required: boolean
}

export type ValidOption<T> = {
  value?: T
  errors: Error[]
}