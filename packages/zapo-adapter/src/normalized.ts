import { getContentType, unwrapMessage, type Proto } from 'zapo-js'
import type { TransportMedia, TransportSelection } from 'yabai/transport'

// Native Zapo processes sender-key distribution before emitting the message.
// These protocol sidecars are not user-visible content; never unwrap protected envelopes.
function contentVariants(body: Proto.IMessage): (keyof Proto.IMessage)[] {
    return Object.entries(body).filter(([k, value]) => k !== 'messageContextInfo' && k !== '$unknowns' &&
        k !== '$$unknownFieldCount' && k !== 'senderKeyDistributionMessage' &&
        k !== 'fastRatchetKeySenderKeyDistributionMessage' && value != null).map(([k]) => k as keyof Proto.IMessage)
}
export interface InboundContent {
    text: string
    selection?: TransportSelection
    nativeSelection?: Proto.IMessage
    context?: Proto.IContextInfo
    media?: TransportMedia
    nativeMedia?: Proto.IMessage
}
export function messageContent(body: Proto.IMessage | null | undefined, messageId: string, nativeEnvelope?: Proto.IMessage): InboundContent | undefined {
    if (!body || typeof body !== 'object' || Array.isArray(body)) return
    const variants = contentVariants(body)
    if (variants.length !== 1) return
    // Classify with the SDK, without letting piggy-backed metadata mask the payload.
    const type = getContentType({ [variants[0]]: body[variants[0]] })
    if (type === 'conversation' && typeof body.conversation === 'string') return { text: body.conversation }
    const extended = type === 'extendedTextMessage' ? body.extendedTextMessage : undefined
    if (extended && typeof extended.text === 'string') return { text: extended.text, context: extended.contextInfo ?? undefined }
    if (type === 'buttonsResponseMessage') {
        const part = body.buttonsResponseMessage
        const id = part?.selectedButtonId
        if (typeof id === 'string' && id.length) return { text: id, selection: { kind: 'button', id },
            context: part?.contextInfo ?? undefined, nativeSelection: { buttonsResponseMessage: part } }
        return
    }
    if (type === 'listResponseMessage') {
        const part = body.listResponseMessage
        const id = part?.singleSelectReply?.selectedRowId
        if (typeof id === 'string' && id.length) return { text: id, selection: { kind: 'list', id },
            context: part?.contextInfo ?? undefined, nativeSelection: { listResponseMessage: part } }
        return
    }
    if (type === 'templateButtonReplyMessage') {
        const part = body.templateButtonReplyMessage
        const id = part?.selectedId
        if (typeof id === 'string' && id.length) return { text: id, selection: { kind: 'button', id },
            context: part?.contextInfo ?? undefined, nativeSelection: { templateButtonReplyMessage: part } }
        return
    }
    let kind: TransportMedia['kind']
    let part
    let nativeMedia: Proto.IMessage
    switch (type) {
        case 'imageMessage':
            kind = 'image'
            part = body.imageMessage
            nativeMedia = { imageMessage: part }
            break
        case 'videoMessage':
            kind = 'video'
            part = body.videoMessage
            nativeMedia = { videoMessage: part }
            break
        case 'ptvMessage':
            kind = 'video'
            part = body.ptvMessage
            nativeMedia = { ptvMessage: part }
            break
        case 'audioMessage':
            kind = 'audio'
            part = body.audioMessage
            nativeMedia = { audioMessage: part }
            break
        case 'stickerMessage':
            kind = 'sticker'
            part = body.stickerMessage
            nativeMedia = { stickerMessage: part }
            break
        case 'documentMessage':
            kind = 'document'
            part = body.documentMessage
            nativeMedia = { documentMessage: part }
            break
        default: return
    }
    if (!part || typeof part !== 'object' || Array.isArray(part) || ('viewOnce' in part && part.viewOnce)) return
    const media: TransportMedia = { id: messageId, kind, mimetype: part.mimetype ?? undefined,
        ...('isAnimated' in part && typeof part.isAnimated === 'boolean' ? { animated: part.isAnimated } : {}),
        ...('fileName' in part && typeof part.fileName === 'string' ? { fileName: part.fileName } : {}) }
    return { text: 'caption' in part && typeof part.caption === 'string' ? part.caption : '', media, nativeMedia: nativeEnvelope ?? nativeMedia, context: part.contextInfo ?? undefined }
}
/** Validate policy before invoking the native SDK's unbounded unwrapMessage.
 * One real payload per layer; protocol and protected content are never promoted
 * into fresh commands. Keep media-specific wrappers for native downloads/replies.
 */
export function unwrapContent(body: Proto.IMessage | null | undefined, options: {
    allowEphemeral: boolean
    allowDeviceSent?: (destination: string | null | undefined) => boolean
}): { body?: Proto.IMessage; nativeEnvelope?: Proto.IMessage; wrappers: string[]; types: string[] } {
    const wrappers: string[] = []
    let types: (keyof Proto.IMessage)[] = []
    let current = body
    let nativeEnvelope: Proto.IMessage | undefined
    let expected: 'documentMessage' | 'stickerMessage' | undefined
    const visited = new Set<Proto.IMessage>()
    for (let depth = 0; depth <= 8; depth++) {
        if (!current || typeof current !== 'object' || Array.isArray(current) || visited.has(current)) break
        visited.add(current)
        types = contentVariants(current)
        if (types.length !== 1) break
        const type = types[0]
        let inner: Proto.IMessage | null | undefined
        switch (type) {
            case 'ephemeralMessage':
                if (!options.allowEphemeral) return { wrappers, types }
                inner = current.ephemeralMessage?.message
                break
            case 'groupMentionedMessage': inner = current.groupMentionedMessage?.message; break
            case 'botForwardedMessage': inner = current.botForwardedMessage?.message; break
            case 'deviceSentMessage':
                if (!options.allowDeviceSent?.(current.deviceSentMessage?.destinationJid)) return { wrappers, types }
                inner = current.deviceSentMessage?.message
                break
            case 'documentWithCaptionMessage':
            case 'audioStickerMessage':
            case 'lottieStickerMessage': {
                const required = type === 'documentWithCaptionMessage' ? 'documentMessage' : 'stickerMessage'
                if (expected && expected !== required) return { wrappers, types }
                expected = required
                nativeEnvelope ??= { [type]: current[type] }
                inner = current[type]?.message
                break
            }
            // Native unwrapMessage also opens these envelopes. That behavior is
            // not appropriate for fresh command dispatch or quoted media access.
            case 'viewOnceMessage':
            case 'viewOnceMessageV2':
            case 'viewOnceMessageV2Extension':
            case 'editedMessage':
            case 'groupStatusMessage':
            case 'groupStatusMessageV2':
            case 'botInvokeMessage':
                return { wrappers, types }
            default: {
                if (expected && type !== expected) return { wrappers, types }
                // Only invoke the SDK after all traversed layers are validated.
                // Reject if its interpretation disagrees with the validated path.
                const normalized = unwrapMessage(body!)
                if (normalized !== current) return { wrappers, types }
                return { body: normalized, nativeEnvelope, wrappers, types }
            }
        }
        wrappers.push(type)
        current = inner
    }
    return { wrappers, types }
}

/** Forward the user-visible payload only, not source-chat quote/expiry or
 * protocol sidecars. Compound stickers need their own forwarding policy. */
export function forwardPayload(body: Proto.IMessage | undefined, content: InboundContent): Proto.IMessage | undefined {
    if (!body || content.selection) return
    if (!content.media) return { conversation: content.text }
    if (content.nativeMedia?.audioStickerMessage || content.nativeMedia?.lottieStickerMessage) return
    if (body.imageMessage) return { imageMessage: { ...body.imageMessage, contextInfo: undefined } }
    if (body.videoMessage) return { videoMessage: { ...body.videoMessage, contextInfo: undefined } }
    if (body.ptvMessage) return { ptvMessage: { ...body.ptvMessage, contextInfo: undefined } }
    if (body.audioMessage) return { audioMessage: { ...body.audioMessage, contextInfo: undefined } }
    if (body.stickerMessage) return { stickerMessage: { ...body.stickerMessage, contextInfo: undefined } }
    if (body.documentMessage) return { documentMessage: { ...body.documentMessage, contextInfo: undefined } }
}
