import { conversations } from '../conversation.js'
import { markEdited } from '../message/conversation-source.js'
import { watchBatch } from './batch.js'
import { EventEmitter } from 'node:events'
import makeWASocket, { proto, type WASocket, type GroupMetadata } from 'baileys'
import type { AuthState, YabaiCache, Logger, MaybePromise } from '../types/index.js'
import type { RuntimeConnection, RuntimeConnectionLifecycle, MessageEnvelope, GroupMetadata as CoreGroupMetadata } from '../transport/types.js'
import { buildSocketConnection, type NativeAuthState, type NativePairingOptions } from './socket.js'

export { isBaileysSocket } from './socket.js'
export type { NativeAuthState, NativeConnection } from './socket.js'

const ProtocolType = proto.Message.ProtocolMessage.Type

export type Instance = {
  authState: MaybePromise<AuthState & { removeCreds?: () => Promise<void> }>
  config: {
    pairing?: NativePairingOptions
  }
  caches: YabaiCache
  handle(message: MessageEnvelope, connection: RuntimeConnection): unknown
  baileys: RuntimeConnectionLifecycle
  logger: Logger
} & EventEmitter

export function buildAdapter(
  instance: Instance,
  createSocket: typeof makeWASocket = makeWASocket,
  observeSocket?: (socket: WASocket, active: () => boolean) => void,
): RuntimeConnectionLifecycle {
  const connection = buildSocketConnection({
    auth: instance.authState as NativeAuthState | PromiseLike<NativeAuthState>,
    get config(): Partial<Parameters<typeof makeWASocket>[0]> {
      return {
        cachedGroupMetadata: async jid => instance.caches.groups.get(jid) as unknown as GroupMetadata | undefined,
        ...instance.config,
        logger: instance.logger as unknown as Parameters<typeof makeWASocket>[0]['logger'],
      }
    },
    get pairing() { return instance.config.pairing },
    async onOpen(conn, active) {
      instance.emit('start', conn)
      if (observeSocket) return
      try {
        const groups = await conn.groupFetchAllParticipating()
        if (active()) {
          for (const [jid, metadata] of Object.entries(groups)) instance.caches.groups.set(jid, metadata as unknown as CoreGroupMetadata)
        }
      } catch (err) { conn.logger.error({ err, event: 'group preload' }, 'Baileys event failed') }
    },
    onStop() { instance.emit('stop') },
    observeSocket: observeSocket ?? ((conn, active) => bindLegacyIngress(instance, conn, active)),
  }, createSocket)
  return connection as unknown as RuntimeConnectionLifecycle
}

function bindLegacyIngress(instance: Instance, conn: WASocket, active: () => boolean): void {
    const report = (event: string, err: unknown) => conn.logger.error({ err, event }, 'Baileys event failed')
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
