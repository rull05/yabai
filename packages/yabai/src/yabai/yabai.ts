import { IngressGate, type IngressOptions, type IngressStats } from './ingress.js'
import { describeCommands, generateHelp, MANIFEST_VERSION, FRAMEWORK_VERSION, type ApplicationManifest, type HelpOptions } from '../manifest.js'
import type { ConversationStore } from '../conversation-store.js'
import { notifyCollectorReady } from '../transport/batch.js'
import { conversations } from '../conversation.js'
import { ensureScheduler, getScheduler, type SchedulerOptions, type SchedulerStats } from '../scheduler.js'
import { EventEmitter } from 'node:events'
import { TraceEngine, hasActiveTrace, withoutTrace, traceSpan, traceStatus, traceDetail, type TraceSubscriptions, type TraceOptions, type TraceStats } from '../trace.js'

import type { MessageEnvelope, RuntimeConnection, RuntimeConnectionLifecycle } from '../transport/types.js'
import { isJidGroup, isJidStatusBroadcast } from '../transport/protocol.js'
import P from 'pino'

import {
  AnyCommand,
  EmptySingleton,
  SingletonBase,
  ContextKeys,
  NewFieldName,
  ReservedContextKey,
  AnyYabaiMessage,
  TransportConnectedCallback,
  YabaiConfig,
  YabaiEventMap,
  MaybeArray,
  MaybePromise,
  ModelRegistry,
} from '../types/index.js'
import { mergeDeep } from '../utils/index.js'

import { Command } from '../command/command.js'
import type { ContextMode } from '../command/prism.js'
import type { ExecutionMode } from '../command/compiler.js'
import { createTransportBridge } from '../transport/bridge.js'
import { requireTransportCapabilities, type TransportAdapter, type TransportInfo, type TransportStatus, type TransportCapability } from '../transport/contract.js'
import { EMPTY_STRING } from '../constants.js'
import { YabaiMessage, prepareGroupContext, readMessageEnvelope } from '../message/message.js'

import { CommandRegistry, CommandEntry } from './command-registry.js'
import { GroupMetadataResolver } from './group-metadata-resolver.js'
import type { Logger, YabaiCache } from '../types/index.js'

import { ApplicationEngine, type ApplicationPhase } from './application.js'
import { commandDeclaration, pluginDefinition, PluginError } from './plugin.js'
import type { AnyPlugin, ApplicationBuilder, ApplicationExtension, ApplicationExtensionResult, CommandDeclarationResult, Decorated, MergeSingleton, MergeMacros, NamedApplicationCommand, PluginContext, PluginCompositionCheck, PluginMacros, PluginSingleton, PluginSource, PluginDefinition, Stored, Modeled } from './plugin.js'
import { modelEntries } from '../command/models.js'
import type { MacroRegistry } from '../command/macro.js'

export type { YabaiCache }

let anonymousPluginId = 0

export class Yabai<S extends SingletonBase = EmptySingleton, M extends MacroRegistry = {}> extends EventEmitter {
  declare readonly '~Singleton': S
  declare readonly '~Macros': M
  #application?: ApplicationEngine
  #standaloneUsed = false
  public config: YabaiConfig
  public logger: Logger
  public caches: YabaiCache
  #transport?: { connection: RuntimeConnectionLifecycle; info: TransportInfo; readonly status: TransportStatus }
  #pluginName?: string

  /** Only a root application owns a connection. */
  get hasTransport(): boolean { return this.#transport !== undefined }
  get connection(): RuntimeConnectionLifecycle { return this.requireTransport().connection }
  get transportInfo(): TransportInfo | undefined { return this.#transport?.info }

  get transportStatus(): TransportStatus | undefined { return this.#transport?.status }

  supports(capability: TransportCapability): boolean {
    return this.requireTransport().info.capabilities.includes(capability)
  }

  requireCapabilities(required: readonly TransportCapability[]): this {
    requireTransportCapabilities(this.requireTransport().info, required)
    return this
  }

  private requireTransport() {
    if (!this.#transport) throw new PluginError('PLUGIN_STATE', 'Transport-free Yabai is a plugin; configure a transport on the root application')
    return this.#transport
  }

  #trace?: TraceEngine
  #ingress?: IngressGate
  #schedulerStopping?: Promise<void>
  #executionMode: ExecutionMode = 'dynamic'
  #contextMode: ContextMode = 'eager'
  #registry: CommandRegistry
  #groupMetadataResolver: GroupMetadataResolver

  constructor(config: { transport: TransportAdapter; name?: never } | { transport?: undefined; name?: string } = {}) {
    super()
    if (!config || typeof config !== 'object' || Array.isArray(config) || Object.keys(config).some(key => key !== 'transport' && key !== 'name')) throw new TypeError('Invalid Yabai configuration')
    if (config.name !== undefined && (typeof config.name !== 'string' || !config.name.trim() || config.name !== config.name.trim())) throw new PluginError('INVALID_PLUGIN', 'Plugin name must be a nonempty trimmed string')
    if (config.transport !== undefined && config.name !== undefined) throw new PluginError('INVALID_PLUGIN', 'Only a transport-free Yabai can have a plugin name')
    this.config = { prefix: EMPTY_STRING }
    this.logger = P({ level: 'silent' })
    const groups = new Map<string, NonNullable<ReturnType<YabaiCache['groups']['get']>>>()
    this.caches = { groups }
    this.#registry = new CommandRegistry(this.logger)
    this.#groupMetadataResolver = new GroupMetadataResolver(this.logger)
    if (config.transport === undefined) {
      this.#pluginName = config.name ?? `(anonymous:${++anonymousPluginId})`
      this.#application = new ApplicationEngine()
      return
    }
    this.#transport = createTransportBridge(this, config.transport, jid => {
      this.#groupMetadataResolver.invalidate(jid)
      if (jid === undefined) groups.clear()
      else groups.delete(jid)
    })
  }

  /** @internal Only declaration-only instances can be mounted as plugins. */
  [pluginDefinition](): PluginDefinition {
    if (this.#pluginName === undefined) throw new PluginError('INVALID_PLUGIN', 'Cannot use a Yabai application with a transport as a plugin')
    return this.composition().getPluginDefinition(this.#pluginName)
  }

  /** Configure once before the first workflow. Use a stable, app-specific namespace. */
  useConversationStore(store: ConversationStore, namespace: string): this {
    this.requireTransport()
    conversations(this).configureStore(store, namespace)
    return this
  }

  getConversationStats(): { sessions: number; waiters: number } {
    const { sessions } = conversations(this)
    let waiters = 0
    for (const session of sessions.values()) if (session.waiter) waiters++
    return { sessions: sessions.size, waiters }
  }

  get commands(): Map<string, CommandEntry> {
    return this.#registry.commands
  }

  private composition(): ApplicationEngine {
    if (!this.#application) {
      if (this.#standaloneUsed || this.commands.size) throw new PluginError('PLUGIN_STATE', 'Cannot combine standalone registrations with application composition; use app.command() or app.group()')
      this.#application = new ApplicationEngine()
    }
    return this.#application
  }

  private assertStandalone(): void {
    if (this.#application) throw new PluginError('PLUGIN_STATE', 'Standalone registration is disabled in composed applications')
    this.requireTransport()
    this.#standaloneUsed = true
  }

  use<P extends AnyPlugin>(source: PluginSource<P>, ..._check: PluginCompositionCheck<S, PluginSingleton<P>, M, PluginMacros<P>>): Yabai<MergeSingleton<S, PluginSingleton<P>>, MergeMacros<M, PluginMacros<P>>> {
    this.composition().use(source)
    return this as unknown as Yabai<MergeSingleton<S, PluginSingleton<P>>, MergeMacros<M, PluginMacros<P>>>
  }

  extend<C extends ApplicationExtensionResult>(configure: (seed: ApplicationBuilder<S, M>) => C): Yabai<C['~Singleton'], C['~Macros']> {
    this.composition().extend(configure as unknown as ApplicationExtension)
    return this as unknown as Yabai<C['~Singleton'], C['~Macros']>
  }

  decorate<const K extends string, V>(name: NewFieldName<K, ReservedContextKey | ContextKeys<S>>, value: V): Yabai<Decorated<S, K, V>, M> {
    this.composition().extend(seed => seed.decorate(name as never, value))
    return this as unknown as Yabai<Decorated<S, K, V>, M>
  }

  state<const K extends string, V>(name: NewFieldName<K, keyof S['store'] | keyof Object | 'prototype'>, value: V): Yabai<Stored<S, K, V>, M> {
    this.composition().extend(seed => seed.state(name as never, value))
    return this as unknown as Yabai<Stored<S, K, V>, M>
  }

  model<const D extends ModelRegistry>(definitions: D & Record<Extract<keyof D, keyof S['models']>, never>): Yabai<Modeled<S, D>, M> {
    const snapshot = Object.freeze(Object.fromEntries(modelEntries(definitions)))
    this.composition().extend(seed => seed.model(snapshot as never))
    return this as unknown as Yabai<Modeled<S, D>, M>
  }

  command<const N extends string>(name: N, configure: (seed: NamedApplicationCommand<N, S, M>) => CommandDeclarationResult): this {
    this.composition().command(commandDeclaration(name, false, configure as unknown as ApplicationExtension))
    return this
  }

  onApplicationStart(callback: (ctx: PluginContext<S>) => MaybePromise<void>): this {
    this.composition().onStart(callback)
    return this
  }

  onApplicationStop(callback: (ctx: PluginContext<S>) => MaybePromise<void>): this {
    this.composition().onStop(callback)
    return this
  }

  get applicationContext(): PluginContext<S> {
    if (!this.#application) throw new PluginError('PLUGIN_STATE', 'Standalone applications have no application context')
    return this.#application.context as PluginContext<S>
  }
  get store(): S['store'] { return this.applicationContext.store }
  get pluginNames(): readonly string[] { return this.#application?.pluginNames ?? Object.freeze([]) }
  get applicationPhase(): ApplicationPhase { return this.#application?.phase ?? 'standalone' }

  /** Prepare declaration metadata only. Does not call run(), connect(), or plugin start hooks. */
  async getManifest(): Promise<ApplicationManifest> {
    if (this.#application && (this.applicationPhase === 'declaring' || this.applicationPhase === 'preparing' || this.applicationPhase === 'failed')) await withoutTrace(() => this.prepareInternal())
    const root = this.#application?.getManifestRoot()
    const scheduler = getScheduler(this)?.configuration
    const ingress = this.#ingress?.configuration
    return Object.freeze({
      manifestVersion: MANIFEST_VERSION, frameworkVersion: FRAMEWORK_VERSION,
      application: this.#application ? 'managed' : 'standalone', executionMode: this.executionMode, contextMode: this.contextMode,
      ...(scheduler ? { scheduler } : {}), ...(ingress ? { ingress } : {}), ...(this.transportInfo ? { transport: this.transportInfo } : {}), plugins: this.#application?.getManifestPlugins() ?? Object.freeze([]),
      models: Object.freeze(root?.models ?? []), macros: Object.freeze(root?.macros ?? []),
      commands: describeCommands([...this.commands].filter(([, entry]) => !this.#application || this.#application.owns(entry.cmd, true)).map(([name, entry]) => [name, entry.cmd] as const), this.config.prefix),
    })
  }

  async getHelp(options?: HelpOptions): Promise<string> { return generateHelp(await this.getManifest(), options) }

  /** Replace trace subscriptions atomically; existing traces keep their configuration. */
  trace(configure: (subscriptions: TraceSubscriptions) => unknown, options?: TraceOptions): this {
    this.requireTransport()
    this.#trace = new TraceEngine(configure, options)
    return this
  }
  disableTrace(): this { this.requireTransport(); this.#trace = undefined; return this }
  getTraceStats(): TraceStats | undefined { return this.#trace?.stats }

  /** Apply a bounded application-wide pool to all matched commands. */
  scheduler(options: SchedulerOptions = {}): this { this.requireTransport(); ensureScheduler(this).configure(options); return this }
  getSchedulerStats(): SchedulerStats | undefined { return getScheduler(this)?.stats }

  /** Bound ordinary message dispatch before routing and metadata hydration. */
  ingress(options: IngressOptions = {}): this {
    this.requireTransport()
    if (this.#schedulerStopping || getScheduler(this)?.accepting === false) throw new Error('Cannot configure ingress while the app is stopped')
    if (this.#ingress) this.#ingress.configure(options)
    else this.#ingress = new IngressGate(options)
    return this
  }
  getIngressStats(): IngressStats | undefined { return this.#ingress?.stats }

  /** @internal Reject oversized normalized batches before constructing envelopes. */
  checkIngressBatch(size: number): void { this.#ingress?.checkBatch(size) }

  get contextMode(): ContextMode { return this.#contextMode }

  useContextMode(mode: ContextMode): this {
    this.requireTransport()
    if (mode !== 'eager' && mode !== 'prism') throw new TypeError('Invalid context mode')
    this.#contextMode = mode
    return this
  }

  /** Opt into deferred group context preparation. Independent of execution compilation. */
  prism(): this { return this.useContextMode('prism') }

  get executionMode(): ExecutionMode { return this.#executionMode }

  /** Select the reference interpreter or closure compiler. Changes affect subsequent dispatches. */
  useExecutionMode(mode: ExecutionMode): this {
    this.requireTransport()
    if (mode !== 'dynamic' && mode !== 'compiled') throw new TypeError('Invalid execution mode')
    this.#executionMode = mode
    if (mode === 'compiled') this.warmExecutionPlans(this.#registry)
    return this
  }

  /** Enable compilation; async plugin declarations are compiled during prepare/run. */
  compile(): this { return this.useExecutionMode('compiled') }

  private warmExecutionPlans(registry: CommandRegistry): void {
    const seen = new Set<AnyCommand>()
    const pending = [...registry.commands.values()].map(entry => entry.cmd)
    while (pending.length) {
      const command = pending.pop()!
      if (seen.has(command)) continue
      seen.add(command)
      command.getExecutionPlanInfo()
      for (const child of Object.values(command.getSubcommands()) as AnyCommand[]) pending.push(child)
    }
  }

  private publish(commands: readonly AnyCommand[]): void {
    const registry = new CommandRegistry(this.logger)
    for (const command of commands) registry.register(command)
    if (this.#executionMode === 'compiled') this.warmExecutionPlans(registry)
    this.#registry = registry
  }

  async prepare(): Promise<this> {
    return this.#trace ? this.#trace.root('prepareApplication', () => this.prepareInternal()) : withoutTrace(() => this.prepareInternal())
  }

  private async prepareInternal(): Promise<this> {
    if (this.#application) await this.#application.prepare(commands => this.publish(commands))
    else if (this.#executionMode === 'compiled') this.warmExecutionPlans(this.#registry)
    return this
  }

  /** @internal Outgoing normalized group messages may need to hydrate after cache invalidation. */
  ensureTransportGroup(jid: string, conn: RuntimeConnection): Promise<void> {
    return this.#groupMetadataResolver.ensureCached(jid, conn, this.caches)
  }

  /** @internal Prevent managed dispatch and redirects from escaping the policy tree. */
  isCommandAllowed(command: AnyCommand): boolean { return !this.#application || this.#application.allowsExecution(command) }

  useLogger(logger: Logger): this {
    this.logger = logger
    this.#registry.setLogger(logger)
    this.#groupMetadataResolver.setLogger(logger)
    return this
  }

  usePrefix(prefix: MaybeArray<string>): this {
    this.requireTransport()
    this.config.prefix = prefix
    return this
  }

  withOptions(options: Partial<YabaiConfig>): this {
    this.requireTransport()
    this.config = mergeDeep(this.config, options)
    return this
  }

  async run(cb?: TransportConnectedCallback): Promise<void> {
    return this.#trace ? this.#trace.root('startApplication', () => this.runInternal(cb)) : withoutTrace(() => this.runInternal(cb))
  }

  private async runInternal(cb?: TransportConnectedCallback): Promise<void> {
    this.requireTransport()
    if (this.#schedulerStopping) throw new Error('Scheduler is stopping')
    this.#ingress?.assertExternal()
    const scheduler = getScheduler(this)
    scheduler?.assertExternal()
    scheduler?.reopen()
    this.#ingress?.reopen()
    conversations(this).closed = false
    if (!this.#application) { this.assertStandalone(); if (this.#executionMode === 'compiled') this.warmExecutionPlans(this.#registry); await traceSpan('transportConnect', () => this.connection.connect(cb)); return }
    await this.#application.run(commands => this.publish(commands), {
      connect: () => this.connection.connect(cb), disconnect: () => this.connection.disconnect(),
    })
  }

  async stop(err?: Error): Promise<void> {
    return this.#trace ? this.#trace.root('stopApplication', () => this.stopInternal(err)) : withoutTrace(() => this.stopInternal(err))
  }

  private async stopInternal(err?: Error): Promise<void> {
    this.requireTransport()
    this.#application?.assertExternal()
    this.#ingress?.assertExternal()
    const scheduler = ensureScheduler(this)
    scheduler.assertExternal()
    const registry = conversations(this)
    registry.assertExternal()
    if (this.#schedulerStopping) return this.#schedulerStopping
    let resolve!: () => void, reject!: (error: unknown) => void
    const task = new Promise<void>((ok, fail) => { resolve = ok; reject = fail })
    this.#schedulerStopping = task.finally(() => { this.#schedulerStopping = undefined })
    try {
      this.#ingress?.close()
      registry.close()
      scheduler.close()
      const stopped = this.#application
        ? this.#application.stop(async () => { await scheduler.drain(); await this.connection.disconnect(err) })
        : Promise.all([scheduler.drain(), registry.drain(), this.#ingress?.drain()]).then(() => traceSpan('transportDisconnect', () => this.connection.disconnect(err)))
      void stopped.then(resolve, reject)
    } catch (error) { reject(error) }
    await this.#schedulerStopping
  }

  on<K extends keyof YabaiEventMap>(
    event: K,
    listener: (payload: YabaiEventMap[K]) => void,
  ): this {
    this.requireTransport()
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
    this.requireTransport()
    return super.once(eventName, listener) as this
  }

  onMessage(callback: (message: AnyYabaiMessage) => void): this {
    this.requireTransport()
    this.on('message', callback)
    return this
  }

  onStart(callback: (conn: RuntimeConnection) => void): this {
    this.requireTransport()
    this.on('start', callback)
    return this
  }

  onStop(callback: () => void): this {
    this.requireTransport()
    this.on('stop', callback)
    return this
  }

  async handle(message: MessageEnvelope, conn: RuntimeConnection): Promise<this> {
    this.requireTransport()
    if (this.#trace) return this.#trace.root('message', () => this.handleInternal(message, conn))
    if (hasActiveTrace()) return withoutTrace(() => this.handleInternal(message, conn))
    if (this.#application) return this.#application.dispatch(() => this.dispatchMessage(message, conn), this)
    return this.dispatchMessage(message, conn)
  }

  private async handleInternal(message: MessageEnvelope, conn: RuntimeConnection): Promise<this> {
    if (this.#application) {
      let admitted = false
      const result = await this.#application.dispatch(() => { admitted = true; return this.dispatchMessage(message, conn) }, this)
      if (!admitted) { traceStatus('skipped'); traceDetail('ignored') }
      return result
    }
    return this.dispatchMessage(message, conn)
  }

  private async dispatchMessage(message: MessageEnvelope, conn: RuntimeConnection): Promise<this> {
    const jid = message.key?.remoteJid
    try {
      if (
        !message.message ||
        !jid ||
        isJidStatusBroadcast(jid)
      ) {
        traceDetail('ignored'); traceStatus('skipped')
        return this
      }

      if (conversations(this).deliver(message)) return this
    } catch (err) {
      traceStatus('error')
      this.logger.error({ err, jid: message.key?.remoteJid }, 'Failed to handle incoming message')
      return this
    }
    return this.#ingress
      ? this.#ingress.dispatch(() => this.dispatchCommands(message, conn, jid), this)
      : this.dispatchCommands(message, conn, jid)
  }

  private async dispatchCommands(message: MessageEnvelope, conn: RuntimeConnection, jid: string): Promise<this> {
    try {
      const group = isJidGroup(jid)
      const deferred = group && this.#contextMode === 'prism' && this.listenerCount('message') === 0 && this.emit === Yabai.prototype.emit
      traceDetail(deferred ? 'prism' : 'eager')
      let msg: AnyYabaiMessage
      let candidates: AnyCommand[]
      let prefix = this.config.prefix
      if (deferred) {
        const envelope = readMessageEnvelope(message)
        candidates = traceSpan('routing', () => this.#registry.resolve(envelope.text, prefix))
        if (!candidates.length) { traceDetail('unmatched'); traceStatus('skipped'); return this }
        msg = traceSpan('context', () => {
          traceDetail('basic')
          return YabaiMessage.createDeferred(this, message, conn,
            jid => this.#groupMetadataResolver.ensureCached(jid, conn, this.caches), envelope)
        })
      } else {
        if (group) await this.#groupMetadataResolver.ensureCached(jid, conn, this.caches)
        msg = traceSpan('context', () => {
          traceDetail('full')
          return YabaiMessage.create(this, message, conn)
        })
        this.emit('message', msg)
        prefix = this.config.prefix
        candidates = traceSpan('routing', () => this.#registry.resolve(String(msg.text ?? ''), prefix))
      }

      if (!candidates.length) { traceDetail('unmatched'); traceStatus('skipped'); return this }
      if (conversations(this).sessions.size) notifyCollectorReady(this)
      await Promise.allSettled(
        candidates.map(async (cmd) => {
          try {
            if (this.#application && !this.#application.owns(cmd, true)) return
            const clone = msg.clone() as AnyYabaiMessage
            // External command implementations may inspect arbitrary context before matching.
            if (deferred && (cmd.constructor !== Command || cmd.handle !== Command.prototype.handle || cmd.runCommand !== Command.prototype.runCommand)) {
              await prepareGroupContext(clone)
            }
            await traceSpan('candidate', () => cmd.handle(this, clone, conn, prefix), cmd.meta.name)
          } catch (err) {
            traceStatus('error')
            this.logger.error({ err, command: cmd.meta.name }, 'Failed to dispatch command')
          }
        }),
      )
    } catch (err) {
      traceStatus('error')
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
    this.assertStandalone()
    this.#registry.register(cmd, filepath)
    return this
  }

  /** Register a named command tree. Group declarations are global within that tree. */
  group<const Name extends string>(
    name: Name,
    configure: (group: NamedApplicationCommand<Name, S, M, 'global'>) => CommandDeclarationResult,
  ): this {
    this.composition().command(commandDeclaration(name, true, configure as unknown as ApplicationExtension))
    return this
  }

  removeCommand(filepath: string): this {
    this.assertStandalone()
    this.#registry.removeCommand(filepath)
    return this
  }

  async reloadCommand(
    filepath: string,
    cb?: (cmd: Command) => MaybePromise<AnyCommand>,
  ): Promise<void> {
    this.assertStandalone()
    await this.#registry.reloadCommand(filepath, cb)
  }

  async loadCommand(
    filepath: string,
    cb?: (cmd: Command) => MaybePromise<AnyCommand>,
  ): Promise<void> {
    this.assertStandalone()
    await this.#registry.loadCommand(filepath, cb)
  }

  async loadCommandsFrom(
    directory: string,
    cb?: (cmd: Command) => MaybePromise<AnyCommand>,
  ): Promise<this> {
    this.assertStandalone()
    await this.#registry.loadCommandsFrom(directory, cb)
    return this
  }
}