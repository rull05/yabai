import { readdir, stat } from 'node:fs/promises'
import path from 'node:path'

import { Command } from '../command/command.js'
import type { AnyCommand, MaybePromise, Logger, MaybeArray } from '../types/index.js'
import { pathToFileURL } from 'node:url'

import { CommandMap } from './command-map.js'
import { CommandRouter } from '../command/router.js'
export type { CommandEntry } from './command-map.js'

const LOADABLE_EXTENSIONS = new Set(['.js', '.mjs', '.cjs', '.ts', '.mts', '.cts'])

export class CommandRegistry {
  readonly commands = new CommandMap()
  #router = new CommandRouter(this.commands)

  resolve(text: string, prefix: MaybeArray<string>): AnyCommand[] {
    return this.#router.resolve(text, prefix)
  }

  #filepathToNames = new Map<string, Set<string>>()
  #revision = 0

  constructor(private logger: Logger) {}

  setLogger(logger: Logger): void { this.logger = logger }

  register(cmd: AnyCommand, filepath?: string): void {
    if (!cmd.meta.name) throw new Error('Command must have a name')
    filepath = filepath ? path.resolve(filepath) : undefined
    const name = cmd.meta.name
    const previous = this.commands.get(name)
    if (previous?.filepath) {
      const names = this.#filepathToNames.get(previous.filepath)
      names?.delete(name)
      if (!names?.size) this.#filepathToNames.delete(previous.filepath)
    }
    this.logger.info(`Registering command ${name}`)
    this.commands.setRegistered(name, cmd, filepath)
    if (filepath) {
      const names = this.#filepathToNames.get(filepath) ?? new Set<string>()
      names.add(name)
      this.#filepathToNames.set(filepath, names)
    }
  }

  removeCommand(filepath: string): boolean {
    filepath = path.resolve(filepath)
    const names = this.#filepathToNames.get(filepath)
    let removed = false
    for (const name of names ?? []) {
      if (this.commands.get(name)?.filepath === filepath) {
        this.commands.delete(name)
        removed = true
      }
    }
    this.#filepathToNames.delete(filepath)
    if (removed) this.logger.info(`Command ${filepath} removed`)
    else this.logger.warn(`Command ${filepath} not found`)
    return removed
  }

  async loadCommand(
    filepath: string,
    cb?: (cmd: Command) => MaybePromise<AnyCommand>,
  ): Promise<void> {
    filepath = path.resolve(filepath)
    const url = pathToFileURL(filepath)
    url.searchParams.set('update', `${Date.now()}-${++this.#revision}`)
    const mod = await import(url.href)
    const candidates = new Set<AnyCommand>()
    for (const value of Object.values(mod)) {
      if (value instanceof Command) candidates.add(value as AnyCommand)
    }

    // Validate all exports before replacing the old registration.
    const next = new Map<string, AnyCommand>()
    for (const candidate of candidates) {
      const cmd = (cb ? await cb(candidate as Command) : undefined) ?? candidate
      if (!(cmd instanceof Command) || !cmd.meta.name) throw new Error('Command must have a name')
      if (next.has(cmd.meta.name)) throw new Error(`Duplicate command name: ${cmd.meta.name}`)
      next.set(cmd.meta.name, cmd)
    }
    if (this.#filepathToNames.has(filepath)) this.removeCommand(filepath)
    for (const cmd of next.values()) this.register(cmd, filepath)
  }

  async reloadCommand(
    filepath: string,
    cb?: (cmd: Command) => MaybePromise<AnyCommand>,
  ): Promise<void> {
    this.logger.info(`Reloading command ${filepath}`)
    await this.loadCommand(filepath, cb)
  }

  async loadCommandsFrom(
    directory: string,
    cb?: (cmd: Command) => MaybePromise<AnyCommand>,
  ): Promise<void> {
    directory = path.resolve(directory)
    const entries = await readdir(directory)

    const results = await Promise.allSettled(
      entries.map(async (item) => {
        const fullpath = path.join(directory, item)
        const stats = await stat(fullpath)

        if (stats.isDirectory()) return this.loadCommandsFrom(fullpath, cb)
        if (!LOADABLE_EXTENSIONS.has(path.extname(fullpath))) return

        return this.loadCommand(fullpath, cb)
      }),
    )

    for (const result of results) {
      if (result.status === 'rejected') {
        this.logger.error(
          { err: result.reason, directory },
          'Failed to load a command file - continuing with the rest',
        )
      }
    }
  }
}