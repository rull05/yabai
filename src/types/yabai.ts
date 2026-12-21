import type {
  AnyMediaMessageContent,
  Contact,
  GroupMetadata,
   AuthenticationState,
  proto,
  UserFacingSocketConfig,
  WAMessage,
  WASocket,
} from 'baileys'

import type {
  Command,
  GroupChat,
  GroupSender,
  Yabai,
  YabaiMessage,
  PrivateChat,
  PrivateSender,
} from '../core.js'
import { Includes, MaybeArray, MaybePromise, Prettify } from './common.js'
import type { ILogger } from 'baileys/lib/Utils/logger.js'

export type WithProp<T, K extends string, V> = T & Record<K, V>

export type AuthState = {
  state: AuthenticationState
  saveCreds: () => Promise<void>
}

export type YabaiCache = {
  groups: {
    get(jid: string): GroupMetadata | undefined
    set(jid: string, metadata: GroupMetadata): void
    has(jid: string): boolean
  }
}



export interface Logger {
    level: string;
    child(obj: Record<string, unknown>): ILogger;
    trace(obj: unknown, msg?: string): void;
    debug(obj: unknown, msg?: string): void;
    info(obj: unknown, msg?: string): void;
    warn(obj: unknown, msg?: string): void;
    error(obj: unknown, msg?: string): void;
}




type MessageObjectKeysRaw = {
  [K in keyof proto.IMessage]: proto.IMessage[K] extends object | null | undefined
    ? K
    : never
}[keyof proto.IMessage]

export type MessageObjectKeys = Exclude<MessageObjectKeysRaw, undefined>
export type AnyMessage = NonNullable<proto.Message[MessageObjectKeys]>

export type YabaiGroupParticipantRole = 'admin' | 'member' | 'superadmin'

export type YabaiMessageKind<Scope extends YabaiCommandScope = 'all'> =
  Scope extends 'all'
    ? 'private' | 'group'
    : Scope extends 'private'
      ? 'private'
      : 'group'

export type IdEntry = {
  pn?: string
  id: string
}

export type YabaiChatGroup = Prettify<
  IdEntry & Omit<GroupMetadata, 'participants'> & GroupChat
>
export type YabaiChatPrivate = Prettify<IdEntry & PrivateChat>
export type YabaiChat<Kind extends YabaiMessageKind> = Kind extends 'group'
  ? YabaiChatGroup
  : YabaiChatPrivate

export type YabaiSenderGroup = Prettify<IdEntry & GroupSender<any>>
export type YabaiSenderPrivate = Prettify<IdEntry & PrivateSender>
export type YabaiSender<Kind extends YabaiMessageKind> = Kind extends 'group'
  ? YabaiSenderGroup
  : YabaiSenderPrivate

export type AnyYabaiMessage = YabaiMessage<'group'> | YabaiMessage<'private'>
export type YabaiCommandScope = YabaiMessageKind | 'all'

export type YabaiUsedCommand = {
  prefix: string
  command: string
  fullCommand: string
}
export type YabaiCommandMatchResult = {
  used: YabaiUsedCommand & { parent: YabaiUsedCommand }
  match: RegExpExecArray | null
  args: string[]
  query: string
  subcommand: AnyCommand | undefined
}

export type YabaiMessageGenerationOpts = Prettify<
  Omit<AnyMediaMessageContent, 'quoted'> & {
    quoted?: WAMessage | null
    to?: string
  }
>

export type AnyYabaiGroupParticipant =
  | YabaiGroupParticipant<'admin'>
  | YabaiGroupParticipant<'member'>
  | YabaiGroupParticipant<'superadmin'>

export type YabaiGroupParticipant<R extends YabaiGroupParticipantRole> = IdEntry & {
  role: R
  isAdmin(): boolean
  isSuperAdmin(): boolean
  isMember(): boolean
}

/** Registry of declaration-time macro factories. */
export type YabaiMacros = import('../command/macro.js').MacroRegistry

/** Redirects accept raw inputs, not replacements for trusted execution context. */
export type RedirectInput = { text?: string; query?: string; args?: string[] }
export type YabaiContextRedirect = (targetCommand: AnyCommand, input?: RedirectInput) => Promise<void>

export type AnyYabaiContext = YabaiContext<any, any, EmptySingleton> & Record<string, unknown>

export type YabaiWASocket = Prettify<Omit<WASocket, 'user'> & { user: Contact }>

export type EmptySingleton = {
  decorator: {}
  derive: {}
  store: {}
  resolve: {}
  options: {}
  arguments: {}
  models: {}
  subcommands: {}
}

export type DefaultContextMetadata = {
  prefix: any
  pattern: any
  name: any
  display: any
  category: any
  permissions: any
  description: any
  aliases: any
  tags: any
  handler: unknown
  subcommand: any
}

/** Context fields available at every stage, including error handling. */
type ContextBase<K extends YabaiCommandScope, M extends CommandMetadata<K>, S extends SingletonBase> =
  (K extends 'all' ? AnyYabaiMessage : YabaiMessage<Extract<K, YabaiMessageKind>>) &
  Omit<YabaiCommandMatchResult, 'subcommand' | 'args'> & {
    conn: YabaiWASocket
    command: Command<K, M, S, any, any, any>
    yabai: Yabai
    readonly conversation: import('../conversation.js').Conversation
    readonly signal: AbortSignal
    redirect: YabaiContextRedirect
    store: S['store']
    subcommands: Readonly<S['subcommands']>
  } & S['decorator']

/** Raw positional tokens remain available alongside named validated arguments. */
export type YabaiContext<K extends YabaiCommandScope = 'all', M extends CommandMetadata<K> = DefaultContextMetadata, S extends SingletonBase = EmptySingleton> = Prettify<
  ContextBase<K, M, S> & S['derive'] & S['resolve'] & {
    options: S['options']
    args: string[] & S['arguments']
  }
>

/** Derive precedes validation and resolution, regardless of declaration order. */
export type YabaiDeriveContext<K extends YabaiCommandScope = 'all', M extends CommandMetadata<K> = DefaultContextMetadata, S extends SingletonBase = EmptySingleton> = Prettify<
  ContextBase<K, M, S> & S['derive'] & { options: {}; args: string[] }
>

/** Errors may occur before validation or any dynamic extension has completed. */
export type YabaiErrorContext<K extends YabaiCommandScope = 'all', M extends CommandMetadata<K> = DefaultContextMetadata, S extends SingletonBase = EmptySingleton> = Prettify<
  ContextBase<K, M, S> & Partial<S['derive']> & Partial<S['resolve']> & {
    options: Partial<S['options']>
    args: string[] & Partial<S['arguments']>
  }
>

/** Names reserved by the message API, execution engine and Object prototype. */
export type ReservedContextKey = keyof AnyYabaiMessage | keyof YabaiCommandMatchResult |
  'conn' | 'command' | 'yabai' | 'conversation' | 'signal' | 'redirect' | 'store' | 'options' | 'subcommands' | 'result' |
  '_conn' | '_yabai' | 'constructor' | 'prototype' | '__proto__' | keyof Object
type KeysOfUnion<T> = T extends unknown ? keyof T : never
export type ContextKeys<S extends SingletonBase> = KeysOfUnion<S['decorator']> | KeysOfUnion<S['derive']> | KeysOfUnion<S['resolve']>
export type ContextExtension<R, S extends SingletonBase> = R & Record<
  (KeysOfUnion<R> & (ReservedContextKey | ContextKeys<S>)) | Exclude<KeysOfUnion<R>, string>, never
>
type IsUnion<T, Whole = T> = T extends Whole ? [Whole] extends [T] ? false : true : never
/** A single key is necessary: registering one of several names cannot guarantee all of them. */
export type NewFieldName<Name extends string, Existing extends PropertyKey> = Name & (
  string extends Name ? never : true extends IsUnion<Name> ? never : Name extends '' | Existing ? never : unknown
)

export type CompositionCheck<A extends SingletonBase, B extends SingletonBase, Parent, Child> =
  [keyof B['subcommands']] extends [never]
    ? [Parent] extends ['all'] ? CompositionFields<A, B> : [Child] extends ['all' | Parent] ? CompositionFields<A, B> : [never]
    : [never]
type CompositionFields<A extends SingletonBase, B extends SingletonBase> =
  Extract<ContextKeys<A>, ContextKeys<B>> | Extract<keyof A['store'], keyof B['store']> |
  Extract<keyof A['options'], keyof B['options']> | Extract<keyof A['arguments'], keyof B['arguments']> |
  Extract<keyof A['models'], keyof B['models']> | Extract<keyof A['subcommands'], keyof B['subcommands']> extends never ? [] : [never]

export type YabaiContextAfter<
  K extends YabaiCommandScope = 'all',
  Metadata extends CommandMetadata<K> = {
    prefix: ''
    pattern: ''
    name: ''
    display: ''
    category: ''
    permissions: 'all'
    description: ''
    aliases: []
    tags: []
    handler: unknown
    subcommand: {}
  },
  Singleton extends SingletonBase = {
    decorator: {}
    derive: {}
    store: {}
    resolve: {}
    options: {}
    arguments: {}
    models: {}
    subcommands: {}
  },
  CurrentCommand extends AnyCommand = AnyCommand,
> = YabaiContext<K, Metadata, Singleton> & {
  result: unknown[]
}

export type YabaiCommandAfterHandler<
  S extends YabaiCommandScope = 'all',
  Metadata extends CommandMetadata<S> = {
    prefix: ''
    pattern: ''
    name: ''
    display: ''
    category: ''
    permissions: 'all'
    description: ''
    aliases: []
    tags: []
    handler: unknown
    subcommand: {}
  },
  Singleton extends SingletonBase = {
    decorator: {}
    derive: {}
    store: {}
    resolve: {}
    options: {}
    arguments: {}
    models: {}
    subcommands: {}
  },
  R = unknown,
> = (ctx: YabaiContextAfter<S, Metadata, Singleton>) => MaybePromise<R>

/** Named callback signature retained in action metadata to keep exported command
 * declarations portable without expanding the entire transport context. */
export type YabaiActionHandler<
  S extends YabaiCommandScope,
  M extends CommandMetadata<S>,
  State extends SingletonBase,
  Result,
> = (ctx: YabaiContext<S, M, State>) => Result

export type YabaiCommandHandler<
  S extends YabaiCommandScope = 'all',
  Metadata extends CommandMetadata<S> = {
    prefix: ''
    pattern: ''
    name: ''
    display: ''
    category: ''
    permissions: 'all'
    description: ''
    aliases: []
    tags: []
    handler: unknown
    subcommand: {}
  },
  Singleton extends SingletonBase = {
    decorator: {}
    derive: {}
    store: {}
    resolve: {}
    options: {}
    arguments: {}
    models: {}
    subcommands: {}
  },
  R = any,
  CurrentCommand extends AnyCommand = AnyCommand,
> = (ctx: YabaiContext<S, Metadata, Singleton>) => MaybePromise<R>

export type YabaiCommandOnError<
  S extends YabaiCommandScope = 'all',
  Err = Error,
  M extends CommandMetadata<S> = DefaultContextMetadata,
  State extends SingletonBase = EmptySingleton,
> = (ctx: YabaiErrorContext<S, M, State>, err: Err) => MaybePromise<any>

export type YabaiRole<S extends YabaiCommandScope = 'all'> = S extends 'group'
  ? 'owner' | 'admin'
  : S extends 'all'
    ? 'owner' | 'admin'
    : 'owner'

export type YabaiCommandOptions<S extends YabaiCommandScope = 'all'> = {
  scope?: S
  before?: MaybeArray<YabaiCommandHandler<S>>
  after?: MaybeArray<YabaiCommandHandler<S>>
  permission?: MaybeArray<YabaiRole<S>>
  prefix?: string | false
  botPerms?: S extends 'group'
    ? MaybeArray<YabaiRole<S>>
    : S extends 'all'
      ? MaybeArray<YabaiRole<S>>
      : never
  tags?: MaybeArray<string>
  description?: string
  help?: MaybeArray<string>
  display?: boolean
}

export type YabaiCommandMetadata<S extends YabaiCommandScope = 'all'> = Prettify<
  Required<Pick<YabaiCommandOptions<S>, 'scope'>> & {
    pattern: RegExp
    before: Array<YabaiCommandHandler<S>>
    after: Array<YabaiCommandHandler<S>>
    prefix?: string | false
    permission?: S extends 'group'
      ? MaybeArray<YabaiRole>
      : MaybeArray<Exclude<YabaiRole, 'admin'>>
    botPerms?: MaybeArray<Exclude<YabaiRole, 'owner'>>
    tags?: MaybeArray<string>
    description?: string
    help?: MaybeArray<string>
    display: boolean
  }
>

export type YabaiCommand<S extends YabaiCommandScope = 'all'> = {
  run: YabaiCommandHandler<S>
  meta: YabaiCommandMetadata<S>
}

export interface PairingOptions {
  number: string
  onCode: (code: string) => any
}

export type YabaiConfig = Omit<UserFacingSocketConfig, 'auth'> & {
  prefix: MaybeArray<string>
  pairing?: Partial<PairingOptions>
}

export type ScopeAssignable<ParentScope, ChildScope> = [
  Extract<ParentScope, 'all'>,
] extends [never]
  ? [ChildScope] extends [ParentScope]
    ? unknown
    : {
        ERROR: 'Subcommand scope must be assignable to parent scope'
        parent: ParentScope
        child: ChildScope
      }
  : unknown

export type Plugin = import('../yabai/plugin.js').PluginSource
export type AnyCommand = Command<any, any, any, any, any, any>
export type YabaiCommandPermissions = 'all' | 'owner' | 'admin' | 'superadmin'

export type CommandConfig<in out Scope extends YabaiCommandScope> = {
  scope: Scope
}

export type HookType = 'beforeHandle' | 'afterHandle' | 'error'
export type HookSubType = 'resolve' | 'options' | 'arguments'
export interface HookStore {
  beforeHandle: HookContainer<YabaiCommandHandler>[]
  afterHandle: HookContainer<YabaiCommandHandler>[]
  error: HookContainer<YabaiCommandOnError>[]
  resolve: HookContainer<YabaiCommandHandler>[]
  arguments: HookContainer<YabaiCommandHandler>[]
  options: HookContainer<YabaiCommandHandler>[]
  hears: HookContainer<YabaiCommandHears>[]
}

export type YabaiCommandHears<Scope extends YabaiCommandScope = any> = (
  ctx: Scope extends 'all' ? AnyYabaiMessage : YabaiMessage<Extract<Scope, YabaiMessageKind>>,
) => MaybePromise<any>

export interface HookContainer<T extends Function = Function> {
  fn: T
  priority: number
  subType?: 'resolve' | 'arguments' | 'options'
}

export type CommandBaseMetadata<Scope extends YabaiCommandScope> = {
  name: string
  pattern: string
  permissions: YabaiCommandPermissions
  description: string
  handler: YabaiCommandHandler<Scope> | unknown
  display: string | undefined
  category: string
}

export type SubcommandMetadata<Scope extends YabaiCommandScope> = Prettify<
  CommandBaseMetadata<Scope> & {}
>

export type CommandMetadata<Scope extends YabaiCommandScope> = Prettify<
  CommandBaseMetadata<Scope> & {
    prefix: string | false
    tags: string[]
    aliases: string[]
    subcommand: { [key: string]: Command }
  }
>

export type SingletonBase = {
  decorator: Record<string, unknown>
  derive: Record<string, unknown>
  store: Record<string, unknown>
  resolve: Record<string, unknown>
  options: Record<string, unknown>
  arguments: Record<string, unknown>
  models: Record<string, import('./options.js').Option>
  subcommands: Record<string, AnyCommand>
}

type ResolvePermissions<
  MetaPerm,
  P extends readonly YabaiCommandPermissions[],
> = MetaPerm extends 'all'
  ? Includes<P, 'all'> extends true
    ? 'all'
    : P[number]
  : MetaPerm | P[number]

export type YabaiEventMap = Prettify<{
  start: WASocket
  stop: void
  message: AnyYabaiMessage
  reaction: { chatId: string; messageId: string; text: string }
  'group.join': { chatId: string; participantIds: readonly string[] }
  'group.leave': { chatId: string; participantIds: readonly string[] }
}>

export type BaileysConnection = {
  connection: WASocket | null
  connect(callback?: (sock: WASocket) => void): Promise<void>
  disconnect(error?: Error): Promise<void>
}

export type BaileysConnectedCallback = (sock: WASocket) => void

export type AllMessages = proto.IMessage[keyof proto.IMessage]

export type WithoutSenderKey = Prettify<
  Exclude<AllMessages, proto.Message.ISenderKeyDistributionMessage | undefined>
>