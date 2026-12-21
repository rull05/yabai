export * from './adapter.js'

import type { WASocket } from 'baileys'
import { isBaileysSocket } from './adapter.js'
import type { Yabai } from '../yabai/yabai.js'
/** Access native-only methods on the legacy Baileys adapter; never cast a portable facade. */
export function getBaileysSocket(app: Yabai<any, any>): WASocket | null {
    if (app.transportInfo) throw new Error('This application uses a normalized transport, not a native Baileys socket')
    const socket = app.connection.connection
    if (!socket) return null
    if (!isBaileysSocket(socket)) throw new Error('Connection was not created by the Baileys adapter')
    return socket
}

export { createBaileysTransport, type BaileysTransportOptions } from './normalized.js'
