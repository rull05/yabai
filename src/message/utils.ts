import type { proto, WAMessage, WASocket } from 'baileys'
import { jidNormalizedUser } from '../transport/protocol.js'

import { IdEntry, MessageObjectKeys, WithoutSenderKey } from '../types/index.js'

export const getInnerMessage = <K extends MessageObjectKeys>(
  message: proto.IMessage,
  key: K,
): WithoutSenderKey | undefined => {
  return (message?.[key] ?? undefined) as WithoutSenderKey | undefined
}

export const getMentions = (
  innerMessage: Exclude<
    ReturnType<typeof getInnerMessage>,
    'ISenderKeyDistributionMessage'
  >,
): string[] => {
  // @ts-ignore trust me bro (3)
  return innerMessage?.contextInfo?.mentionedJid ?? []
}

export const ensureReturnString = (str?: string | null): string => {
  return str ?? ''
}

export const parseSenderId = (msg: WAMessage, conn: WASocket): IdEntry => {
  const key = msg.key ?? {}

  if (key.fromMe)
    return {
      id: jidNormalizedUser(conn.user?.lid),
      pn: jidNormalizedUser(conn.user?.id),
    }
  if (key.participant) return { id: key.participant, pn: key.participantAlt }
  if (msg.participant) return { id: msg.participant }
  return { id: key.remoteJid!, pn: key.remoteJidAlt ?? undefined }
}

export const parseChatId = (msg: WAMessage): IdEntry => {
  return { pn: msg.key.remoteJidAlt, id: msg.key.remoteJid! }
}