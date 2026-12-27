import type { Boom } from '@hapi/boom'
import makeWASocket, { DisconnectReason, isJidGroup, type BinaryNode, type AuthenticationState, type WASocket } from 'baileys'
import type { TransportPairingOptions } from 'yabai/transport'
import { generate } from '../utils/qrcode-terminal.js'

export type NativeAuthState = { state: AuthenticationState; saveCreds(): Promise<void>; removeCreds?: () => Promise<void> }
export type NativeConnection = { connection: WASocket | null; connect(callback?: (socket: WASocket) => void): Promise<void>; disconnect(error?: Error): Promise<void> }
export type NativePairingOptions = TransportPairingOptions
type BaileysConnectedCallback = (socket: WASocket) => void
type SocketConfig = Parameters<typeof makeWASocket>[0]
type ObserveSocket = (socket: WASocket, active: () => boolean) => void
type SocketOptions = {
  auth: NativeAuthState | PromiseLike<NativeAuthState>
  config: Partial<SocketConfig>
  pairing?: NativePairingOptions
  onQr?(qr: string): void
  observeSocket: ObserveSocket
  onOpen?(socket: WASocket, active: () => boolean): void | Promise<void>
  onStop?(): void
  onTerminalClose?(statusCode: number): void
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
  // Serialize accepted writes across socket generations, including logout cleanup.
  let authWrites = Promise.resolve()
  const queueAuth = (write: () => Promise<void>, report: (err: unknown) => void) => {
    authWrites = authWrites.then(write).catch(report)
    return authWrites
  }

  const clearReconnect = () => {
    if (reconnectTimer !== undefined) clearTimeout(reconnectTimer)
    reconnectTimer = undefined
  }

  const scheduleReconnect = (callback?: BaileysConnectedCallback, restart = false) => {
    if (stopped || reconnectTimer !== undefined) return
    const attempt = attempts++
    const delay = restart && attempt === 0 ? 0 : Math.min(30_000, 1_000 * 2 ** Math.min(attempt, 5))
    const scheduledGeneration = generation
    reconnectTimer = setTimeout(() => {
      if (stopped || generation !== scheduledGeneration) return
      reconnectTimer = undefined
      const connecting = adapter.connect(callback)
      const retryGeneration = generation
      void connecting.catch(err => {
        if (stopped || generation !== retryGeneration) return
        options.config.logger?.error({ err }, 'Failed to reconnect')
        scheduleReconnect(callback)
      })
    }, delay)
    return delay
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
        await authWrites
        if (stopped || token !== generation) return
        const { state, saveCreds, removeCreds } = await options.auth
        if (stopped || token !== generation) return
        const config = options.config
        if (config.autoConnect === false) throw new TypeError('Yabai owns socket reconnection; autoConnect: false is not supported')
        const pairing = options.pairing
        const number = pairing?.number?.trim().replace(/^\+/, '')
        if (pairing !== undefined && (!number || !/^[1-9]\d{6,14}$/.test(number))) {
          throw new TypeError('Pairing requires an international phone number (7–15 digits)')
        }
        const onCode = pairing?.onCode
        const conn = createSocket({
          ...config,
          autoConnect: true,
          ...(pairing !== undefined ? { printQRInTerminal: false } : {}),
          auth: { creds: state.creds, keys: state.keys },
        })
        nativeSockets.add(conn)
        adapter.connection = conn
        const active = () => !stopped && generation === token && adapter.connection === conn
        let pairingRequested = false
        let warnedRegistered = false
        let warnedPasskey = false
        let opened = false
        const report = (event: string, err: unknown) => conn.logger.error({ err, event }, 'Baileys event failed')

        try {
          conn.ev.on('connection.update', async update => {
            if (!active()) return
            try {
              if (update.connection === 'close') {
                adapter.connection = null
                const statusCode = (update.lastDisconnect?.error as Boom | undefined)?.output?.statusCode
                const terminal = statusCode === DisconnectReason.loggedOut || statusCode === DisconnectReason.forbidden ||
                  statusCode === DisconnectReason.multideviceMismatch || statusCode === DisconnectReason.connectionReplaced
                if (terminal && statusCode !== undefined) {
                  stopped = true
                  attempts = 0
                  clearReconnect()
                  if (statusCode === DisconnectReason.loggedOut && removeCreds) {
                    void queueAuth(removeCreds, err => report('removeCreds', err))
                  }
                  conn.logger.warn({ statusCode, retry: false, registered: state.creds.registered === true }, 'Baileys connection closed; automatic reconnect stopped')
                  options.onTerminalClose?.(statusCode)
                } else {
                  const retryDelayMs = scheduleReconnect(callback, statusCode === DisconnectReason.restartRequired)
                  conn.logger.warn({ statusCode, retry: retryDelayMs !== undefined, retryDelayMs, registered: state.creds.registered === true }, 'Baileys connection closed')
                }
                return
              }
              if (update.connection === 'open' && !opened) {
                opened = true
                attempts = 0
                conn.logger.info('Baileys connection opened')
                if (options.onOpen) await options.onOpen(conn, active)
                if (active() && callback) await callback(conn)
              }
              if (active() && !warnedPasskey && 'passkeyRequired' in update && update.passkeyRequired) {
                warnedPasskey = true
                conn.logger.warn({ event: 'passkeyRequired' }, 'WhatsApp requires a passkey; Baileys cannot complete this linking challenge')
              }
              if (update.qr && active()) {
                if (pairing !== undefined) {
                  if (conn.authState.creds.registered) {
                    if (!warnedRegistered) {
                      warnedRegistered = true
                      conn.logger.warn('Pairing requested with registered credentials; QR suppressed. Use a fresh session if reauthentication is required.')
                    }
                    return
                  }
                  if (pairingRequested) return
                  pairingRequested = true
                  let code: string
                  try {
                    code = await conn.requestPairingCode(number!)
                  } catch (err) {
                    pairingRequested = false
                    throw err
                  }
                  if (!active()) return
                  if (onCode) onCode.call(pairing, code)
                  else console.log('Pairing code:', code)
                } else {
                  if (options.onQr) options.onQr(update.qr)
                  else generate(update.qr, { small: true })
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
            await queueAuth(saveCreds, err => report('creds.update', err))
          })
          options.observeSocket(conn, active)
        } catch (err) {
          // A partially installed socket must never be reused after setup fails.
          if (adapter.connection === conn) adapter.connection = null
          try { conn.end(undefined) } catch (cleanupError) { report('socket setup rollback', cleanupError) }
          throw err
        }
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
      try { conn?.end(error) } finally {
        try { if (wasRunning) options.onStop?.() } finally { await authWrites }
      }
    },
  }
  return adapter
}
