import { EventEmitter } from 'node:events'

import { Boom } from '@hapi/boom'
import makeWASocket, {
  BinaryNode,
  DisconnectReason,
  isJidGroup,
  proto,
  WAMessage,
  WASocket,
} from 'baileys'

import type { AuthState, YabaiCache } from '../types/index.js'
import type {
  BaileysConnectedCallback,
  BaileysConnection,
  Logger,
  MaybePromise,
} from '../types/index.js'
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

export const buildAdapter = (instance: Instance) => {
  return {
    connection: null,
    async connect(callback?: BaileysConnectedCallback): Promise<void> {
      const {
        state,
        saveCreds,
        removeCreds: deleteAuthState,
      } = await maybeAwait(instance.authState)

      const conn = makeWASocket({
        auth: {
          creds: state.creds,
          keys: state.keys,
        },
        cachedGroupMetadata: async (jid) => instance.caches.groups.get(jid),
        ...instance.config,
        logger: instance.logger,
      })

      this.connection = conn

      conn.ev.on('connection.update', async (update) => {
        const { connection, lastDisconnect } = update

        if (connection === 'close') {
          if (
            (lastDisconnect?.error as Boom)?.output?.statusCode !==
            DisconnectReason.loggedOut
          ) {
            instance.baileys.connect(callback)
          } else {
            await deleteAuthState?.()
            conn.logger.info('Connection closed. You are logged out.')
          }
        } else if (connection === 'open') {
          instance.emit('start', conn)
          const groupsMetadata = Object.entries(await conn.groupFetchAllParticipating())
          groupsMetadata.forEach(([groupId, metadata]) =>
            instance.caches.groups.set(groupId, metadata),
          )

          if (callback) callback(conn)
        }

        if (update.qr) {
          if (instance.config.pairing?.number && !conn.authState.creds.registered) {
            conn.logger.info(
              'Requesting pairing code for number:',
              instance.config.pairing.number,
            )
            const pairingCode = await conn.requestPairingCode(
              instance.config.pairing.number,
            )
            if (instance.config.pairing.onCode) {
              instance.config.pairing.onCode(pairingCode)
            } else {
              // TODO:
              console.log('Pairing code:', pairingCode)
            }
          } else {
            qrcode.generate(update.qr, { small: true })
          }
        }
      })

      const isBinaryNode = (node: any): node is BinaryNode => {
        return node && typeof node.tag == 'string'
      }

      conn.ws.on('CB:notification', async (node: BinaryNode) => {
        if (isJidGroup(node.attrs.from)) {
          const { content } = node
          if (content && isBinaryNode(content[0])) {
            switch (content[0].tag) {
              case 'ephemeral':
              case 'not_ephemeral':
                conn.ev.emit('groups.update', [{ id: node.attrs.from }])
                break
            }
          }
        }
      })

      conn.ev.on('creds.update', () => saveCreds())
      conn.ev.on('messages.upsert', async (m) => {
        if (m.type === 'notify') {
          for (const msg of m.messages) {
            if (!msg.message) continue
            if (msg.message.protocolMessage) {
              const protocol = msg.message.protocolMessage
              switch (protocol.type) {
                case ProtocolType.MESSAGE_EDIT:
                  conn.ev.emit('messages.upsert', {
                    type: 'notify',
                    messages: [
                      proto.WebMessageInfo.fromObject({
                        key: msg.key,
                        message: protocol.editedMessage,
                      }) as WAMessage,
                    ],
                  })
                  break
              }
            }
            instance.handle(msg, conn)
          }
        }
      })

      conn.ev.on('groups.update', async ([event]) => {
        if (!event) return
        if (!event.id) return
        conn.logger.info(`Group[${event?.id}] update`)
        const metadata = await conn.groupMetadata(event.id)
        instance.caches.groups.set(event?.id!, metadata)
      })

      this.connection = conn
    },
    async disconnect(error?: Error) {
      if (!this.connection) return
      instance.emit('stop')
      this.connection.end(error)
    },
  } as BaileysConnection
}
