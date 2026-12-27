import { createTransport as createBaileysAdapter, type TransportOptions } from './baileys/normalized.js'
import type { TransportAdapter } from 'yabai/transport'

export type { TransportOptions }

/** The adapter owns socket creation; applications supply auth and lifecycle options. */
export function createTransport(options: TransportOptions): TransportAdapter {
    return createBaileysAdapter(options)
}
