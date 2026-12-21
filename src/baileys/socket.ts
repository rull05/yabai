import type { Boom } from '@hapi/boom'
import makeWASocket, { DisconnectReason, isJidGroup, type BinaryNode, type AuthenticationState, type WASocket } from 'baileys'
import { generate } from '../utils/qrcode-terminal.js'

export type NativeAuthState = { state: AuthenticationState; saveCreds(): Promise<void>; removeCreds?: () => Promise<void> }
export type NativeConnection = { connection: WASocket | null; connect(callback?: (socket: WASocket) => void): Promise<void>; disconnect(error?: Error): Promise<void> }
export interface NativePairingOptions { number?: string; onCode?(code: string): void }
type BaileysConnectedCallback = (socket: WASocket) => void
type SocketConfig = Parameters<typeof makeWASocket>[0]
type ObserveSocket = (socket: WASocket, active: () => boolean) => void
type SocketOptions = {
  auth: NativeAuthState | PromiseLike<NativeAuthState>
  config: Partial<SocketConfig>
  pairing?: NativePairingOptions
  observeSocket: ObserveSocket
  onOpen?(socket: WASocket, active: () => boolean): void | Promise<void>
  onStop?(): void
}

const nativeSockets = new WeakSet<object>()
/** Native handles are issued only by this copy of the adapter. */
export function isBaileysSocket(value: unknown): value is WASocket {
  return value !== null && typeof value === 'object' && nativeSockets.has(value)
}

/** Native socket lifecycle shared by both Baileys entry points. */
export function buildSocketConnection(options: SocketOptions, createSocket: typeof makeWASocket): NativeConnection {
  let generation = 0
  let pending: Promise<void> | undefined
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined
  let attempts = 0
  let stopped = true

  const clearReconnect = () => {
    if (reconnectTimer) clearTimeout(reconnectTimer)
    reconnectTimer = undefined
  }

  const scheduleReconnect = (callback?: BaileysConnectedCallback) => {
    if (stopped || reconnectTimer) return
    const delay = Math.min(30_000, 1_000 * 2 ** Math.min(attempts++, 5))
    reconnectTimer = setTimeout(() => {
      reconnectTimer = undefined
      if (stopped) return
      void adapter.connect(callback).catch(err => {
        options.config.logger?.error({ err }, 'Failed to reconnect')
        scheduleReconnect(callback)
      })
    }, delay)
  }

  const adapter: NativeConnection = {
    connection: null,
    async connect(callback) {
      if (pending) return pending
      if (adapter.connection) return
      stopped = false
      clearReconnect()
      const token = ++generation
      const task = async () => {
        const { state, saveCreds, removeCreds } = await options.auth
        if (stopped || token !== generation) return
        const conn = createSocket({
          ...options.config,
          auth: { creds: state.creds, keys: state.keys },
        })
        nativeSockets.add(conn)
        adapter.connection = conn
        const active = () => !stopped && generation === token && adapter.connection === conn
        let pairingRequested = false
        const report = (event: string, err: unknown) => conn.logger.error({ err, event }, 'Baileys event failed')

        conn.ev.on('connection.update', async update => {
          if (!active()) return
          try {
            if (update.connection === 'close') {
              adapter.connection = null
              if ((update.lastDisconnect?.error as Boom | undefined)?.output?.statusCode === DisconnectReason.loggedOut) {
                stopped = true
                clearReconnect()
                await removeCreds?.()
                conn.logger.info('Connection closed. You are logged out.')
              } else {
                scheduleReconnect(callback)
              }
              return
            }
            if (update.connection === 'open') {
              attempts = 0
              if (options.onOpen) await options.onOpen(conn, active)
              if (active() && callback) await callback(conn)
            }
            if (update.qr && active()) {
              const pairing = options.pairing
              if (pairing?.number && !conn.authState.creds.registered) {
                if (pairingRequested) return
                pairingRequested = true
                try {
                  const code = await conn.requestPairingCode(pairing.number)
                  if (!active()) return
                  if (pairing.onCode) pairing.onCode(code)
                  else console.log('Pairing code:', code)
                } catch (err) {
                  pairingRequested = false
                  throw err
                }
              } else {
                generate(update.qr, { small: true })
              }
            }
          } catch (err) {
            report('connection.update', err)
          }
        })

        conn.ws.on('CB:notification', (node: BinaryNode) => {
          if (!active()) return
          const child = node.content?.[0]
          if (isJidGroup(node.attrs.from) && child && typeof child === 'object' && 'tag' in child &&
              (child.tag === 'ephemeral' || child.tag === 'not_ephemeral')) {
            conn.ev.emit('groups.update', [{ id: node.attrs.from }])
          }
        })

        conn.ev.on('creds.update', async () => {
          if (!active()) return
          try { await saveCreds() } catch (err) { report('creds.update', err) }
        })
        options.observeSocket(conn, active)
      }
      pending = task()
      try { await pending } finally { if (generation === token) pending = undefined }
    },
    async disconnect(error) {
      const wasRunning = !stopped
      stopped = true
      ++generation
      clearReconnect()
      pending = undefined
      attempts = 0
      const conn = adapter.connection
      adapter.connection = null
      try { conn?.end(error) } finally { if (wasRunning) options.onStop?.() }
    },
  }
  return adapter
}
