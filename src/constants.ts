export const PUNCTUATION = '!"#$%&\'()*+,-./:;<=>?@[\\]^_`{|}~' as const
export const ANY_MESSAGE_CONTENT_KEYS = [
  'text',
  'linkPreview',
  'mentions',
  'contextInfo',
  'edit',
  'viewOnce',
  'image',
  'caption',
  'jpegThumbnail',
  'mimetype',
  'video',
  'gifPlayback',
  'ptv',
  'audio',
  'ptt',
  'seconds',
  'sticker',
  'isAnimated',
  'document',
  'fileName',
  'poll',
  'contacts',
  'location',
  'react',
  'buttonReply',
  'type',
  'groupInvite',
  'listReply',
  'pin',
  'time',
  'product',
  'businessOwnerJid',
  'body',
  'footer',
  'sharePhoneNumber',
  'requestPhoneNumber',
  'forward',
  'force',
  'delete',
  'disappearingMessagesInChat',
] as const

export const WHATSAPP_INVITE_REGEX =
  /^(https?:\/\/)?chat\.whatsapp\.com\/(?:invite\/)?([a-zA-Z0-9_-]{22})$/

export enum DOWNLOADABLE_MESSAGE {
  stickerMessage,
  imageMessage,
  videoMessage,
  documentMessage,
}

export const EMPTY_STRING = ''