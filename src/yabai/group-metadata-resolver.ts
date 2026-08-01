import { WASocket } from 'baileys'

import type { Logger, YabaiCache } from '../types/index.js'

const FAILURE_COOLDOWN_MS = 30_000


export class GroupMetadataResolver {
  #inFlight = new Map<string, Promise<void>>()
  #lastFailureAt = new Map<string, number>()

  constructor(private readonly logger: Logger) {}

  async ensureCached(jid: string, conn: WASocket, caches: YabaiCache): Promise<void> {
    if (caches.groups.has(jid)) return

    const pending = this.#inFlight.get(jid)
    if (pending) return pending

    const failedAt = this.#lastFailureAt.get(jid)
    if (failedAt !== undefined && Date.now() - failedAt < FAILURE_COOLDOWN_MS) {
      return
    }

    const fetchPromise = this.#fetch(jid, conn, caches)
    this.#inFlight.set(jid, fetchPromise)
    try {
      await fetchPromise
    } finally {
      this.#inFlight.delete(jid)
    }
  }

  async #fetch(jid: string, conn: WASocket, caches: YabaiCache): Promise<void> {
    try {
      const metadata = await conn.groupMetadata(jid)
      caches.groups.set(jid, metadata)
      this.#lastFailureAt.delete(jid)
    } catch (error) {
      this.#lastFailureAt.set(jid, Date.now())
      this.logger.warn({ err: error, jid }, 'Failed to fetch group metadata')
    }
  }
}