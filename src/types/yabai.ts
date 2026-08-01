import {
  AnyMediaMessageContent,
  Contact,
  GroupMetadata,
   AuthenticationState,
  proto,
  UserFacingSocketConfig,
  WAMessage,
  WASocket,
} from 'baileys'

import {
  Command,
  GroupChat,
  GroupSender,
  Yabai,
  YabaiMessage,
  PrivateChat,
  PrivateSender,
} from '../index.js'
import { Includes, MaybeArray, MaybePromise, Prettify } from './common.js'
import { ILogger } from 'baileys/lib/Utils/logger.js'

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

export type YabaiMacros = {
  sender: Record<string, () => any>
}

export type YabaiContextRedirect = (
  targetCommand: AnyCommand,
  contextModifications?: Partial<AnyYabaiContext>,
) => Promise<void>

export type AnyYabaiContext = YabaiContext<any>

// user on Context.conn is already connected so the user field must be required
export type YabaiWASocket = Prettify<Omit<WASocket, 'user'> & { 
  user: Contact
}>

export type YabaiContext<
  K extends YabaiCommandScope = 'all',
  Metadata extends CommandMetadata<K> = {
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
  },
  Singleton extends SingletonBase = {
    decorator: {}
    resolve: {}
    options: {}
    arguments: {}
    subcommands: {}
  },
> = Prettify<
  (K extends 'all' ? AnyYabaiMessage : YabaiMessage<Extract<K, YabaiMessageKind>>) &
    Omit<YabaiCommandMatchResult, 'subcommand'> & {
      conn: YabaiWASocket
    } & Singleton['decorator'] &
    Singleton['resolve'] & {
      options: Singleton['options']
      args: Singleton['arguments']
      subcommands: Singleton['subcommands']
      command: Command<K, Metadata, Singleton>
      yabai: Yabai
      redirect: YabaiContextRedirect
    }
>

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
    resolve: {}
    options: {}
    arguments: {}
    subcommands: {}
  },
  CurrentCommand extends AnyCommand = AnyCommand,
> = YabaiContext<K, Metadata, Singleton> & {
  result: unknown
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
    resolve: {}
    options: {}
    arguments: {}
    subcommands: {}
  },
  R = unknown,
> = (ctx: YabaiContextAfter<S, Metadata, Singleton>) => MaybePromise<R>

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
    resolve: {}
    options: {}
    arguments: {}
    subcommands: {}
  },
  R = any,
  CurrentCommand extends AnyCommand = AnyCommand,
> = (ctx: YabaiContext<S, Metadata, Singleton>) => MaybePromise<R>

export type YabaiCommandOnError<
  S extends YabaiCommandScope = 'all',
  Err extends unknown = Error,
> = (ctx: YabaiContext<S>, err: Err) => MaybePromise<any>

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

export type Plugin = Yabai | ((yabai: Yabai) => any)
export type AnyCommand = Command<any, any, any>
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
  ctx: YabaiMessage<Scope extends 'all' ? any : Scope>,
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
  resolve: Record<string, unknown>
  options: Record<string, unknown>
  arguments: Record<string, unknown>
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