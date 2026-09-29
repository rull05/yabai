import { readdir, stat } from 'node:fs/promises'
import path from 'node:path'

import { Command } from '../command/command.js'
import type { AnyCommand, MaybePromise, Logger } from '../types/index.js'
import { isPlainObject } from '../utils/index.js'
import { pathToFileURL } from 'node:url'


const LOADABLE_EXTENSIONS = new Set(['.js', '.mjs', '.cjs', '.ts', '.mts', '.cts'])

export type CommandEntry = { cmd: AnyCommand; filepath?: string }

export class CommandRegistry {
  readonly commands = new Map<string, CommandEntry>()

  #filepathToName = new Map<string, string>()

  constructor(private readonly logger: Logger) {}

  register(cmd: AnyCommand, filepath?: string): void {
    if (!cmd.meta.name) throw new Error('Command must have a name')
    this.logger.info(`Registering command ${cmd.meta.name}`)
    this.commands.set(cmd.meta.name, { cmd, filepath })
    if (filepath) this.#filepathToName.set(filepath, cmd.meta.name)
  }

  removeCommand(filepath: string): boolean {
    const name = this.#filepathToName.get(filepath)
    if (name && this.commands.delete(name)) {
      this.#filepathToName.delete(filepath)
      this.logger.info(`Command ${filepath} removed`)
      return true
    }
    this.logger.warn(`Command ${filepath} not found`)
    return false
  }

  async loadCommand(
    filepath: string,
    cb?: (cmd: Command) => MaybePromise<AnyCommand>,
  ): Promise<void> {
    filepath = path.resolve(filepath)
    // If a previous load of this file registered under a different
    // command name (the file was edited to rename the command), evict
    // the stale entry - otherwise a rename across a hot-reload leaves an
    // orphaned copy sitting under the old name forever.
    const previousName = this.#filepathToName.get(filepath)

    const registerAndCallback = async (cmd: AnyCommand) => {
      if (cb) await cb(cmd as Command)
      if (previousName && previousName !== cmd.meta.name) {
        this.commands.delete(previousName)
      }
      this.register(cmd, filepath)
    }

    const url = pathToFileURL(filepath)
    url.searchParams.set('update', String(Date.now()))
    const mod = await import(url.href)
    if (mod.default instanceof Command) await registerAndCallback(mod.default)
    else if (mod instanceof Command) await registerAndCallback(mod)
    else if (isPlainObject(mod)) {
      for (const value of Object.values(mod)) {
        if (value instanceof Command) await registerAndCallback(value as AnyCommand)
      }
    }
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