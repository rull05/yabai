import type { MaybeArray } from '../types/index.js'

/** Internal metadata for commands whose matching semantics are known to the router. */
export interface RoutingInfo {
  prefix: MaybeArray<string> | false
  names: readonly string[]
}

// A shared epoch avoids retaining command/router subscriptions indefinitely.
// Only commands that have been inspected by a router can invalidate an index.
let revision = 0
export const routingRevision = (): number => revision
export const invalidateRouting = (): void => { revision++ }
