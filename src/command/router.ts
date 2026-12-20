import type { AnyCommand, MaybeArray } from '../types/index.js'
import type { CommandMap, CommandEntry } from '../yabai/command-map.js'
import { matchCommandHead, NO_PREFIX_LIST, normalizePrefixes, sortPrefixesDesc } from './prefix.js'
import { routingRevision } from './routing-state.js'

type Prefix = MaybeArray<string> | false
type Candidate = { entry: CommandEntry; order: number }
type PrefixGroup = Map<string, Candidate[]>

/** Candidate selection only. Command.handle remains authoritative for matching,
 *  hears, scope, subcommands, validation and execution. */
export class CommandRouter {
  #groups = new Map<Prefix, PrefixGroup>()
  #fallback: Candidate[] = []
  #registryRevision = -1
  #routingRevision = -1

  constructor(private readonly commands: CommandMap) {}

  private rebuild(): void {
    const groups = new Map<Prefix, PrefixGroup>()
    const fallback: Candidate[] = []
    let order = 0
    for (const entry of this.commands.values()) {
      const candidate = { entry, order: order++ }
      // External map entries can replace their cmd property without notification.
      // Keep them on the conservative path and read cmd at dispatch time.
      const info = this.commands.isManaged(entry) && typeof entry.cmd.getRoutingInfo === 'function'
        ? entry.cmd.getRoutingInfo() : null
      if (!info) {
        fallback.push(candidate)
        continue
      }
      if (!info.names.length) continue
      let group = groups.get(info.prefix)
      if (!group) groups.set(info.prefix, group = new Map())
      for (const name of new Set(info.names)) {
        const matches = group.get(name)
        if (matches) matches.push(candidate)
        else group.set(name, [candidate])
      }
    }
    this.#groups = groups
    this.#fallback = fallback
    this.#registryRevision = this.commands.revision
    this.#routingRevision = routingRevision()
  }

  resolve(text: string, globalPrefix: MaybeArray<string>): AnyCommand[] {
    if (this.#registryRevision !== this.commands.revision || this.#routingRevision !== routingRevision()) {
      this.rebuild()
    }
    const candidates = [...this.#fallback]
    for (const [prefix, group] of this.#groups) {
      // Arrays are intentionally grouped by reference: in-place edits are visible
      // without scanning registered commands or retaining stale prefix snapshots.
      const prefixes = prefix === false ? NO_PREFIX_LIST :
        sortPrefixesDesc(normalizePrefixes(prefix === '' ? globalPrefix : prefix))
      const head = matchCommandHead(text, prefixes)
      if (!head) continue
      const matches = group.get(head.commandCandidate)
      if (matches) for (const candidate of matches) candidates.push(candidate)
    }
    // Preserve registration order, including collisions and multiple map entries.
    if (candidates.length > 1) candidates.sort((a, b) => a.order - b.order)
    return candidates.map(({ entry }) => entry.cmd)
  }
}
