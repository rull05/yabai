import { EventEmitter } from 'node:events'
import type { Boom } from '@hapi/boom'
import makeWASocket, { BinaryNode, DisconnectReason, isJidGroup, proto, WASocket } from 'baileys'
import type { AuthState, YabaiCache, BaileysConnectedCallback, BaileysConnection, Logger, MaybePromise } from '../types/index.js'
import { maybeAwait, qrcode } from '../utils/index.js'

const ProtocolType = proto.Message.ProtocolMessage.Type

export type Instance = {
  authState: MaybePromise<AuthState & { removeCreds?: () => Promise<void> }>
  config: {
    pairing?: {
      number?: string
      onCode?(code: string): void
    }
  }
  caches: YabaiCache
  handle(message: proto.IWebMessageInfo, connection: WASocket): any
  baileys: BaileysConnection
  logger: Logger
} & EventEmitter

export const buildAdapter = (
  instance: Instance,
  createSocket: typeof makeWASocket = makeWASocket,
): BaileysConnection => {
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
        instance.logger.error({ err }, 'Failed to reconnect')
        scheduleReconnect(callback)
      })
    }, delay)
  }

  const adapter: BaileysConnection = {
    connection: null,
    async connect(callback) {
      if (pending) return pending
      if (adapter.connection) return
      stopped = false
      clearReconnect()
      const token = ++generation
      const task = async () => {
        const { state, saveCreds, removeCreds } = await maybeAwait(instance.authState)
        if (stopped || token !== generation) return
        const conn = createSocket({
          auth: { creds: state.creds, keys: state.keys },
          cachedGroupMetadata: async jid => instance.caches.groups.get(jid),
          ...instance.config,
          logger: instance.logger,
        })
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
              instance.emit('start', conn)
              try {
                const groups = await conn.groupFetchAllParticipating()
                if (active()) {
                  for (const [jid, metadata] of Object.entries(groups)) instance.caches.groups.set(jid, metadata)
                }
              } catch (err) {
                report('group preload', err)
              }
              if (active() && callback) await callback(conn)
            }
            if (update.qr && active()) {
              const pairing = instance.config.pairing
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
                qrcode.generate(update.qr, { small: true })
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
        conn.ev.on('messages.upsert', async event => {
          if (!active() || event.type !== 'notify') return
          for (const msg of event.messages) {
            if (!active()) break
            if (!msg.message) continue
            try {
              const protocol = msg.message.protocolMessage
              if (protocol) {
                if (protocol.type === ProtocolType.MESSAGE_EDIT && protocol.editedMessage) {
                  await instance.handle(proto.WebMessageInfo.fromObject({
                    ...msg,
                    key: protocol.key ?? msg.key,
                    message: protocol.editedMessage,
                  }), conn)
                }
                continue
              }
              await instance.handle(msg, conn)
            } catch (err) {
              report('messages.upsert', err)
            }
          }
        })
        conn.ev.on('groups.update', async events => {
          for (const event of events) {
            if (!active()) break
            if (!event.id) continue
            try {
              const metadata = await conn.groupMetadata(event.id)
              if (active()) instance.caches.groups.set(event.id, metadata)
            } catch (err) {
              report('groups.update', err)
            }
          }
        })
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
      try { conn?.end(error) } finally { if (wasRunning) instance.emit('stop') }
    },
  }
  return adapter
}
