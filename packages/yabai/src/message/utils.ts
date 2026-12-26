import type { MessageBody, MessageEnvelope, RuntimeConnection } from '../transport/types.js'
import { jidNormalizedUser } from '../transport/protocol.js'

import { IdEntry, MessageObjectKeys, WithoutSenderKey } from '../types/index.js'

export const getInnerMessage = <K extends MessageObjectKeys>(
  message: MessageBody,
  key: K,
): WithoutSenderKey | undefined => {
  return message?.[key] ?? undefined
}

export const getContextInfo = (innerMessage: ReturnType<typeof getInnerMessage>) =>
  innerMessage && typeof innerMessage === 'object' && 'contextInfo' in innerMessage
    ? innerMessage.contextInfo ?? undefined
    : undefined

export const getMentions = (innerMessage: ReturnType<typeof getInnerMessage>): string[] =>
  getContextInfo(innerMessage)?.mentionedJid ?? []

export const ensureReturnString = (str?: string | null): string => {
  return str ?? ''
}

export const parseSenderId = (msg: MessageEnvelope, conn: RuntimeConnection): IdEntry => {
  const key = msg.key ?? {}

  if (key.fromMe)
    return {
      id: jidNormalizedUser(conn.user?.lid) || jidNormalizedUser(conn.user?.id),
      pn: jidNormalizedUser(conn.user?.id),
    }
  if (key.participant) return { id: key.participant, pn: key.participantAlt ?? undefined }
  if (msg.participant) return { id: msg.participant }
  return { id: key.remoteJid!, pn: key.remoteJidAlt ?? undefined }
}

export const parseChatId = (msg: MessageEnvelope): IdEntry => {
  return { pn: msg.key.remoteJidAlt ?? undefined, id: msg.key.remoteJid! }
}