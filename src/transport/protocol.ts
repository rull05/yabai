// Portable codec for the normalized adapter's deliberately small wire subset.
// The legacy entry point installs the real Baileys codec, preserving existing
// behavior for arbitrary native messages. No Baileys runtime import here.
import { randomBytes } from 'node:crypto'
import type * as Native from 'baileys'

const decode = (jid: string | undefined | null) => {
    if (typeof jid !== 'string') return undefined
    const match = /^([^@:_]+)(?:_(\d+))?(?::(\d+))?@([^@]+)$/.exec(jid)
    if (!match) return undefined
    return { user: match[1], server: match[4], device: match[3] ? Number(match[3]) : undefined }
}
const normalize = (jid: string | undefined | null) => {
    const decoded = decode(jid)
    return decoded ? `${decoded.user}@${decoded.server === 'c.us' ? 's.whatsapp.net' : decoded.server}` : ''
}
export let jidDecode = decode as typeof Native.jidDecode
export let jidNormalizedUser = normalize as typeof Native.jidNormalizedUser
export let isJidGroup = ((jid: string | undefined | null) => typeof jid === 'string' && jid.endsWith('@g.us')) as typeof Native.isJidGroup
export let isJidStatusBroadcast = ((jid: string | undefined | null) => jid === 'status@broadcast') as typeof Native.isJidStatusBroadcast
export let isLidUser = ((jid: string | undefined | null) => typeof jid === 'string' && jid.endsWith('@lid')) as typeof Native.isLidUser
export let areJidsSameUser = ((a: string | undefined, b: string | undefined) => {
    const first = decode(a), second = decode(b)
    return !!first && !!second && first.user === second.user
}) as typeof Native.areJidsSameUser
export let getContentType = ((message: Native.proto.IMessage | undefined | null) => Object.keys(message ?? {}).find(key => key === 'conversation' || key === 'reactionMessage' || key === 'extendedTextMessage')) as typeof Native.getContentType
export let normalizeMessageContent = ((message: Native.proto.IMessage | undefined | null) => message ?? undefined) as typeof Native.normalizeMessageContent
export let generateMessageIDV2 = (() => randomBytes(16).toString('hex')) as typeof Native.generateMessageIDV2
export let downloadMediaMessage = (async () => { throw new Error('Media download requires a native transport') }) as typeof Native.downloadMediaMessage
export let pinTypes = { PIN_FOR_ALL: 1, UNPIN_FOR_ALL: 2 } as typeof Native.proto.PinInChat.Type

/** @internal Native codec is installed only by the legacy entry point. */
export function installNativeProtocol(native: typeof Native): void {
    ;({ jidDecode, jidNormalizedUser, isJidGroup, isJidStatusBroadcast, isLidUser, areJidsSameUser, getContentType, normalizeMessageContent, generateMessageIDV2, downloadMediaMessage } = native)
    pinTypes = native.proto.PinInChat.Type
}
