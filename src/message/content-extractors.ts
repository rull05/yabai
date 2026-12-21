import type { proto } from 'baileys'
import { getContentType } from '../transport/protocol.js'

import { MessageObjectKeys } from '../types/index.js'
import { ensureReturnString } from './utils.js'

// --- mimetype ---

type MimetypeExtractor = (msg: proto.IMessage) => string

const MIME_EXTRACTORS: Partial<Record<MessageObjectKeys, MimetypeExtractor>> = {
  imageMessage: (msg) => ensureReturnString(msg.imageMessage?.mimetype),
  documentMessage: (msg) => ensureReturnString(msg.documentMessage?.mimetype),
  videoMessage: (msg) => ensureReturnString(msg.videoMessage?.mimetype),
  audioMessage: (msg) => ensureReturnString(msg.audioMessage?.mimetype),
  stickerMessage: (msg) => ensureReturnString(msg.stickerMessage?.mimetype),
}

export const getMimetype = (msg: proto.IMessage): string => {
  if (!msg) return ''
  const type = getContentType(msg) as MessageObjectKeys
  return MIME_EXTRACTORS[type]?.(msg) ?? ''
}

// --- animated (video / non-sticker image / animated sticker) ---

export const getAnimated = (msg: proto.IMessage): boolean => {
  if (!msg) return false
  const mime = getMimetype(msg)
  const type = getContentType(msg)
  if (/^video/i.test(mime)) return true
  if (/^image/i.test(mime) && type !== 'stickerMessage') return false
  if (type === 'stickerMessage') return !!msg.stickerMessage?.isAnimated
  return false
}

// --- text extraction ---

type TextExtractor = (msg: proto.IMessage) => string

const TEXT_EXTRACTORS: Partial<Record<MessageObjectKeys | 'conversation', TextExtractor>> = {
  conversation: (msg) => ensureReturnString(msg.conversation),
  imageMessage: (msg) => ensureReturnString(msg.imageMessage?.caption),
  documentMessage: (msg) => ensureReturnString(msg.documentMessage?.caption),
  videoMessage: (msg) => ensureReturnString(msg.videoMessage?.caption),
  extendedTextMessage: (msg) => ensureReturnString(msg.extendedTextMessage?.text),
  listResponseMessage: (msg) =>
    ensureReturnString(msg.listResponseMessage?.singleSelectReply?.selectedRowId),
  buttonsResponseMessage: (msg) =>
    ensureReturnString(msg.buttonsResponseMessage?.selectedButtonId),
  templateButtonReplyMessage: (msg) =>
    ensureReturnString(msg.templateButtonReplyMessage?.selectedId),
  interactiveResponseMessage: (msg) =>
    ensureReturnString(
      JSON.parse(
        msg.interactiveResponseMessage?.nativeFlowResponseMessage?.paramsJson!,
      )?.id,
    ),
  messageContextInfo: (msg) =>
    ensureReturnString(
      msg.buttonsResponseMessage?.selectedButtonId ||
        msg.listResponseMessage?.singleSelectReply?.selectedRowId ||
        msg.interactiveResponseMessage?.nativeFlowResponseMessage?.name,
    ),
}

export const getMessageText = (message: proto.IMessage): string => {
  if (!message) return ''
  const type = getContentType(message) as MessageObjectKeys | 'conversation'
  return TEXT_EXTRACTORS[type]?.(message) ?? ''
}

// --- text mutation (used by YabaiMessage#setText) ---

type TextSetter = (message: proto.IMessage, text: string) => void

export const TEXT_SETTERS: Partial<Record<MessageObjectKeys | 'conversation', TextSetter>> = {
  conversation: (m, text) => {
    m.conversation = text
  },
  extendedTextMessage: (m, text) => {
    if (m.extendedTextMessage) m.extendedTextMessage.text = text
    else m.extendedTextMessage = { text }
  },
  imageMessage: (m, text) => {
    if (m.imageMessage) m.imageMessage.caption = text
  },
  videoMessage: (m, text) => {
    if (m.videoMessage) m.videoMessage.caption = text
  },
  documentMessage: (m, text) => {
    if (m.documentMessage) m.documentMessage.caption = text
  },
}

// --- misc ---

export const isViewonce = (type: string, message: proto.IMessage): boolean => {
  if (!message) return false
  // @ts-ignore
  return message[type]?.viewOnce
}

export const isDownloadableType = (
  type: string,
  downloadable: Record<string, unknown>,
): boolean => downloadable[type] !== undefined