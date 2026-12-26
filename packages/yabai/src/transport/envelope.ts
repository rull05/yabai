import type { Readable } from 'node:stream'
import type { TransportMedia, TransportMediaKind, TransportSelection } from './contract.js'
import type { MessageBody, MessageEnvelope } from './types.js'

export const mediaFields = {
    image: 'imageMessage',
    video: 'videoMessage',
    audio: 'audioMessage',
    sticker: 'stickerMessage',
    document: 'documentMessage',
} as const satisfies Record<TransportMediaKind, keyof MessageBody>

type NormalizedContent = Readonly<{
    type: keyof MessageBody
    text: string
    mimetype?: string
    media?: TransportMedia
    selection?: TransportSelection
    quoted?: MessageEnvelope
    forward?: (chatId: string) => Promise<MessageEnvelope>
    download?: (mode: 'buffer' | 'stream') => Promise<Buffer | Readable>
}>

/** Internal sidecar; normalized messages never need native wire decoding. */
export const normalizedContent = new WeakMap<MessageEnvelope, NormalizedContent>()
