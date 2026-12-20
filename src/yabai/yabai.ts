import { EventEmitter } from 'node:events'

import NodeCache from '@cacheable/node-cache'
import { WAMessage, WASocket, isJidGroup, isJidStatusBroadcast } from 'baileys'
import P from 'pino'

import {
  AnyCommand,
  EmptySingleton,
  AnyYabaiMessage,
  BaileysConnectedCallback,
  BaileysConnection,
  YabaiConfig,
  YabaiEventMap,
  MaybeArray,
  MaybePromise,
  PairingOptions,
} from '../types/index.js'
import { mergeDeep } from '../utils/index.js'

import { Command } from '../command/command.js'
import { buildAdapter } from '../baileys/adapter.js'
import { EMPTY_STRING } from '../constants.js'
import { YabaiMessage } from '../message/message.js'

import { CommandRegistry, CommandEntry } from './command-registry.js'
import { GroupMetadataResolver } from './group-metadata-resolver.js'
import type { AuthState, Logger, WithProp, YabaiCache } from '../types/index.js'

export type { AuthState, YabaiCache }


export class Yabai extends EventEmitter {
  public config: YabaiConfig
  public logger: Logger
  public caches: YabaiCache
  public readonly baileys: BaileysConnection
  public readonly authState: MaybePromise<AuthState>

  #registry: CommandRegistry
  #groupMetadataResolver: GroupMetadataResolver

  constructor(config: { auth: MaybePromise<AuthState>, baileys?: (inst: Yabai) => BaileysConnection } ) {
    super()
    this.authState = config.auth
    this.config = { prefix: EMPTY_STRING }
    this.logger = P({ level: 'info' })
    this.caches = {
      groups: new NodeCache({ stdTTL: 0, useClones: false }),
    }
    this.#registry = new CommandRegistry(this.logger)
    this.#groupMetadataResolver = new GroupMetadataResolver(this.logger)
    this.baileys = config.baileys ? config.baileys(this) : buildAdapter(this)
  }

  get commands(): Map<string, CommandEntry> {
    return this.#registry.commands
  }

  decorate<const Name extends string, const Value>(
    name: Name,
    value: Value,
  ): WithProp<this, Name, Value> {
    Object.assign(this, { [name]: value })
    return this as WithProp<this, Name, Value>
  }

  usePairing(opt: PairingOptions): this {
    this.config.pairing = opt
    return this
  }

  useLogger(logger: Logger): this {
    this.logger = logger
    return this
  }

  usePrefix(prefix: MaybeArray<string>): this {
    this.config.prefix = prefix
    return this
  }

  useCaches(caches: YabaiCache): this {
    this.caches = mergeDeep(this.caches, caches)
    return this
  }

  withOptions(options: Partial<YabaiConfig>): this {
    this.config = mergeDeep(this.config, options)
    return this
  }

  async run(cb?: BaileysConnectedCallback): Promise<void> {
    await this.baileys.connect(cb)
  }

  async stop(err?: Error): Promise<void> {
    await this.baileys.disconnect(err)
  }

  on<K extends keyof YabaiEventMap>(
    event: K,
    listener: (payload: YabaiEventMap[K]) => void,
  ): this {
    return super.on(event, listener) as this
  }

  emit<K extends keyof YabaiEventMap>(eventName: K, args: YabaiEventMap[K]): boolean {
    return super.emit(eventName, args)
  }

  off<K extends keyof YabaiEventMap>(
    eventName: K,
    listener: (payload: YabaiEventMap[K]) => void,
  ): this {
    return super.off(eventName, listener) as this
  }

  once<K extends keyof YabaiEventMap>(
    eventName: K,
    listener: (payload: YabaiEventMap[K]) => void,
  ): this {
    return super.once(eventName, listener) as this
  }

  onMessage(callback: (message: AnyYabaiMessage) => void): this {
    this.on('message', callback)
    return this
  }

  onStart(callback: (conn: WASocket) => void): this {
    this.on('start', callback)
    return this
  }

  onStop(callback: () => void): this {
    this.on('stop', callback)
    return this
  }

  async handle(message: WAMessage, conn: WASocket): Promise<this> {
    try {
      if (
        !message.message ||
        !message.key?.remoteJid ||
        isJidStatusBroadcast(message.key.remoteJid)
      ) {
        return this
      }

      if (isJidGroup(message.key.remoteJid)) {
        await this.#groupMetadataResolver.ensureCached(message.key.remoteJid, conn, this.caches)
      }

      const msg = YabaiMessage.create(this, message, conn)
      this.emit('message', msg)

      const prefix = this.config.prefix

      await Promise.all(
        this.#registry.resolve(String(msg.text ?? ''), prefix).map(async (cmd) => {
          try {
            await cmd.handle(this, msg.clone() as AnyYabaiMessage, conn, prefix)
          } catch (err) {
            this.logger.error({ err, command: cmd.meta.name }, 'Failed to dispatch command')
          }
        }),
      )
    } catch (err) {
      this.logger.error({ err, jid: message.key?.remoteJid }, 'Failed to handle incoming message')
    }
    return this
  }

  preprocessTemplate(template: string, data: Record<string, unknown>): string {
    let result = template
    for (const [key, value] of Object.entries(data)) {
      result = result.replaceAll(`%${key}`, String(value))
    }
    return result
  }

  register(cmd: AnyCommand, filepath?: string): this {
    this.#registry.register(cmd, filepath)
    return this
  }

  /** Register a named command tree. Group declarations are global within that tree. */
  group<const Name extends string, Result extends AnyCommand>(
    name: Name,
    configure: (group: Command<'all', Omit<Command['~Metadata'], 'name' | 'pattern'> & { name: Name; pattern: `${Name}` }, EmptySingleton, 'global'>) => Result,
  ): this {
    if (!name || /\s/.test(name)) throw new TypeError('Group name must be a single nonempty token')
    const root = new Command().name(name).as('global')
    const result = configure(root)
    if ((result as AnyCommand) !== root || result.meta.name !== name) throw new TypeError('Group callback must return its supplied builder with the original name')
    if (!Object.keys(result.getSubcommands()).length) throw new TypeError('Group must have at least one child')
    return this.register(result)
  }

  removeCommand(filepath: string): this {
    this.#registry.removeCommand(filepath)
    return this
  }

  async reloadCommand(
    filepath: string,
    cb?: (cmd: Command) => MaybePromise<AnyCommand>,
  ): Promise<void> {
    await this.#registry.reloadCommand(filepath, cb)
  }

  async loadCommand(
    filepath: string,
    cb?: (cmd: Command) => MaybePromise<AnyCommand>,
  ): Promise<void> {
    await this.#registry.loadCommand(filepath, cb)
  }

  async loadCommandsFrom(
    directory: string,
    cb?: (cmd: Command) => MaybePromise<AnyCommand>,
  ): Promise<this> {
    await this.#registry.loadCommandsFrom(directory, cb)
    return this
  }
}