import type { AnyCommand } from '../types/index.js'

export type CommandEntry = { cmd: AnyCommand; filepath?: string }

/** Preserve the public Map API while tracking structural edits. */
export class CommandMap extends Map<string, CommandEntry> {
  #revision = 0
  #managed = new WeakSet<CommandEntry>()

  constructor() { super() }

  get revision(): number { return this.#revision }

  override set(key: string, entry: CommandEntry): this {
    super.set(key, entry)
    this.#revision++
    return this
  }

  override delete(key: string): boolean {
    const removed = super.delete(key)
    if (removed) this.#revision++
    return removed
  }

  override clear(): void {
    if (!this.size) return
    super.clear()
    this.#revision++
  }

  setRegistered(key: string, command: AnyCommand, filepath?: string): void {
    let cmd = command
    const changed = () => { this.#revision++ }
    const entry: CommandEntry = {
      get cmd() { return cmd },
      set cmd(next) { cmd = next; changed() },
      filepath,
    }
    Object.defineProperty(entry, 'cmd', { configurable: false })
    this.#managed.add(entry)
    this.set(key, entry)
  }

  isManaged(entry: CommandEntry): boolean { return this.#managed.has(entry) }
}
