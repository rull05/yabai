import { getContentType, type AnyMessageContent, type WAMessage } from 'baileys'
import { TransportUnsupportedError, type TransportMedia, type TransportMediaSend } from '../transport/contract.js'

/** Only recognize supported, ordinary media; do not unwrap view-once content. */
export function nativeMedia(raw: WAMessage) {
    const body = raw.message
    const type = getContentType(body ?? undefined)
    const describe = (kind: TransportMedia['kind'], part: {
        caption?: string | null
        mimetype?: string | null
        fileName?: string | null
        isAnimated?: boolean | null
        viewOnce?: boolean | null
    } | null | undefined) => {
        if (!part || part.viewOnce) return
        return {
            text: part.caption ?? '',
            media: { kind, mimetype: part.mimetype ?? undefined, fileName: part.fileName ?? undefined, animated: part.isAnimated ?? undefined },
        }
    }
    switch (type) {
        case 'imageMessage': return describe('image', body?.imageMessage)
        case 'videoMessage': return describe('video', body?.videoMessage)
        case 'audioMessage': return describe('audio', body?.audioMessage)
        case 'stickerMessage': return describe('sticker', body?.stickerMessage)
        case 'documentMessage': return describe('document', body?.documentMessage)
        case 'documentWithCaptionMessage': return describe('document', body?.documentWithCaptionMessage?.message?.documentMessage)
    }
}

export function mediaContent(request: TransportMediaSend): AnyMessageContent {
    const { source, caption, mimetype, fileName } = request
    const mentions = request.mentions?.length ? [...request.mentions] : undefined
    if (fileName !== undefined && request.kind !== 'document') throw new TransportUnsupportedError('file name on non-document media')
    switch (request.kind) {
        case 'image': return { image: source, caption, mimetype, mentions }
        case 'video': return { video: source, caption, mimetype, mentions }
        case 'document':
            if (mentions) throw new TransportUnsupportedError('mentions on document media')
            return { document: source, caption, mimetype: mimetype ?? 'application/octet-stream', fileName }
        case 'audio':
            if (caption !== undefined || mentions) throw new TransportUnsupportedError('caption or mentions on audio media')
            return { audio: source, mimetype }
        case 'sticker':
            if (caption !== undefined || mentions) throw new TransportUnsupportedError('caption or mentions on sticker media')
            return { sticker: source, mimetype }
    }
}
