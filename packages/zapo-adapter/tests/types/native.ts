// Opt-in test against the actual installed Zapo SDK, not a simulated declaration.
import { WaClient, ConsoleLogger, type WaStore } from 'zapo-js'
import { createTransport, type ZapoClient, type ZapoAuthStore } from '@yabaijs/zapo-adapter'
import type { TransportAdapter } from 'yabai/transport'

declare const store: WaStore
const auth: ZapoAuthStore = store
const logger = new ConsoleLogger('debug')
const native: ZapoClient = new WaClient({ store, sessionId: 'yabai' }, logger)
export const transport: TransportAdapter = createTransport({ auth, sessionId: 'yabai', logger })
// @ts-expect-error client creation is the adapter's responsibility
createTransport({ client: native })
