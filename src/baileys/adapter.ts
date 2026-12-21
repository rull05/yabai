import { conversations } from '../conversation.js'
import { markEdited } from '../message/conversation-source.js'
import { watchBatch } from './batch.js'
import { EventEmitter } from 'node:events'
import type { Boom } from '@hapi/boom'
import makeWASocket, { BinaryNode, DisconnectReason, isJidGroup, proto, WASocket, type AuthenticationState, type GroupMetadata } from 'baileys'
import type { AuthState, YabaiCache, Logger, MaybePromise } from '../types/index.js'
import type { RuntimeConnection, RuntimeConnectionLifecycle, MessageEnvelope, GroupMetadata as CoreGroupMetadata } from '../transport/types.js'
import { maybeAwait, qrcode } from '../utils/index.js'

export type NativeAuthState = { state: AuthenticationState; saveCreds(): Promise<void>; removeCreds?: () => Promise<void> }
export type NativeConnection = { connection: WASocket | null; connect(callback?: (sock: WASocket) => void): Promise<void>; disconnect(error?: Error): Promise<void> }
type BaileysConnectedCallback = (sock: WASocket) => void

const nativeSockets = new WeakSet<object>()
/** Native handles are issued only by this adapter. */
export function isBaileysSocket(value: unknown): value is WASocket {
  return value !== null && typeof value === 'object' && nativeSockets.has(value)
}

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
  handle(message: MessageEnvelope, connection: RuntimeConnection): unknown
  baileys: RuntimeConnectionLifecycle
  logger: Logger
} & EventEmitter

export const buildAdapter = (
  instance: Instance,
  createSocket: typeof makeWASocket = makeWASocket,
  observeSocket?: (socket: WASocket, active: () => boolean) => void,
): RuntimeConnectionLifecycle => {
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

  const adapter: NativeConnection = {
    connection: null,
    async connect(callback) {
      if (pending) return pending
      if (adapter.connection) return
      stopped = false
      clearReconnect()
      const token = ++generation
      const task = async () => {
        const { state, saveCreds, removeCreds } = await maybeAwait(instance.authState) as NativeAuthState
        if (stopped || token !== generation) return
        const conn = createSocket({
          auth: { creds: state.creds, keys: state.keys },
          cachedGroupMetadata: async jid => instance.caches.groups.get(jid) as unknown as GroupMetadata | undefined,
          ...instance.config,
          logger: instance.logger as unknown as NonNullable<Parameters<typeof makeWASocket>[0]>['logger'],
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
              instance.emit('start', conn)
              try {
                const groups = observeSocket ? {} : await conn.groupFetchAllParticipating()
                if (active()) {
                  for (const [jid, metadata] of Object.entries(groups)) instance.caches.groups.set(jid, metadata as unknown as CoreGroupMetadata)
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
        if (observeSocket) {
          observeSocket(conn, active)
          return
        }

        conn.ev.on('messages.upsert', async event => {
          if (!active() || event.type !== 'notify') return
          const registry = conversations(instance)
          const consumed = new Set<number>()
          let index = 0
          const scan = () => {
            if (!active()) return
            for (let i = index + 1; i < event.messages.length; i++) {
              const msg = event.messages[i]!
              if (consumed.has(i) || !msg.message || msg.message.protocolMessage) continue
              try {
                if (registry.deliver(msg as unknown as MessageEnvelope)) consumed.add(i)
              } catch (err) { report('messages.upsert', err) }
            }
          }
          const unwatch = event.messages.length > 1 ? watchBatch(instance, scan) : undefined
          try {
            for (; index < event.messages.length && active(); index++) {
              const msg = event.messages[index]!
              if (!msg.message || consumed.has(index)) continue
              try {
                const protocol = msg.message.protocolMessage
                if (protocol && !(protocol.type === ProtocolType.MESSAGE_EDIT && protocol.editedMessage)) continue
                const incoming = protocol ? proto.WebMessageInfo.fromObject({
                  ...msg, key: protocol.key ?? msg.key, message: protocol.editedMessage,
                }) : msg
                if (protocol) markEdited(incoming)
                await instance.handle(incoming as unknown as MessageEnvelope, conn as unknown as RuntimeConnection)
              } catch (err) { report('messages.upsert', err) }
            }
          } finally { unwatch?.() }
        })
        conn.ev.on('messages.reaction', entries => {
          if (!active()) return
          for (const { key, reaction } of entries) {
            if (!key.remoteJid || !key.id) continue
            // Baileys puts the actor's envelope in reaction.key, not in the target key.
            if (reaction.key?.id && reaction.key.remoteJid === key.remoteJid) {
              conversations(instance).deliver({
                key: reaction.key as unknown as MessageEnvelope['key'], message: { reactionMessage: { key: key as unknown as MessageEnvelope['key'], text: reaction.text } },
              })
            }
            instance.emit('reaction', { chatId: key.remoteJid, messageId: key.id, text: reaction.text ?? '' })
          }
        })
        conn.ev.on('group-participants.update', update => {
          if (!active() || (update.action !== 'add' && update.action !== 'remove')) return
          instance.emit(update.action === 'add' ? 'group.join' : 'group.leave', {
            chatId: update.id, participantIds: update.participants.map(participant => participant.id),
          })
        })
        conn.ev.on('groups.update', async events => {
          for (const event of events) {
            if (!active()) break
            if (!event.id) continue
            try {
              const metadata = await conn.groupMetadata(event.id)
              if (active()) instance.caches.groups.set(event.id, metadata as unknown as CoreGroupMetadata)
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
  return adapter as unknown as RuntimeConnectionLifecycle
}
