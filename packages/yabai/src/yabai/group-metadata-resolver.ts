import { hasActiveTrace, traceSpan, traceStatus, traceDetail } from '../trace.js'
import type { RuntimeConnection } from '../transport/types.js'

import type { Logger, YabaiCache } from '../types/index.js'

const FAILURE_COOLDOWN_MS = 30_000


export class GroupMetadataResolver {
  #inFlight = new Map<string, Promise<void>>()
  #lastFailureAt = new Map<string, number>()
  #tokens = new Map<string, object>()

  /** Invalidate in-flight results as well as the failure cooldown. */
  invalidate(jid?: string): void {
    if (jid === undefined) { this.#tokens.clear(); this.#inFlight.clear(); this.#lastFailureAt.clear() }
    else { this.#tokens.delete(jid); this.#inFlight.delete(jid); this.#lastFailureAt.delete(jid) }
  }

  constructor(private logger: Logger) {}

  setLogger(logger: Logger): void { this.logger = logger }

  async ensureCached(jid: string, conn: RuntimeConnection, caches: YabaiCache): Promise<void> {
    return traceSpan('metadata', () => this.resolve(jid, conn, caches))
  }

  private async resolve(jid: string, conn: RuntimeConnection, caches: YabaiCache): Promise<void> {
    if (caches.groups.has(jid)) { traceDetail('hit'); return }

    const pending = this.#inFlight.get(jid)
    if (pending) {
      if (!hasActiveTrace()) return pending
      traceDetail('shared')
      await pending
      if (!caches.groups.has(jid)) traceStatus('error')
      return
    }

    const failedAt = this.#lastFailureAt.get(jid)
    if (failedAt !== undefined && Date.now() - failedAt < FAILURE_COOLDOWN_MS) {
      traceDetail('cooldown'); traceStatus('error')
      return
    }

    traceDetail('fetch')
    const token = {}
    this.#tokens.set(jid, token)
    const fetchPromise = this.#fetch(jid, conn, caches, token)
    this.#inFlight.set(jid, fetchPromise)
    try {
      await fetchPromise
    } finally {
      if (this.#tokens.get(jid) === token) { this.#inFlight.delete(jid); this.#tokens.delete(jid) }
    }
  }

  async #fetch(jid: string, conn: RuntimeConnection, caches: YabaiCache, token: object): Promise<void> {
    try {
      const metadata = await conn.groupMetadata(jid)
      if (this.#tokens.get(jid) !== token) { traceStatus('skipped'); return }
      caches.groups.set(jid, metadata)
      this.#lastFailureAt.delete(jid)
    } catch (error) {
      traceStatus('error')
      if (this.#tokens.get(jid) !== token) return
      this.#lastFailureAt.set(jid, Date.now())
      this.logger.warn({ err: error, jid }, 'Failed to fetch group metadata')
    }
  }
}