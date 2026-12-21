// The compatibility codec only uses Yabai-owned WhatsApp shapes. Native
// protobuf normalization and media operations are supplied at the adapter edge.
import { randomBytes } from 'node:crypto'
import type { MessageBody, MessageEnvelope } from './types.js'
import type { Logger } from '../types/yabai.js'

type Jid = string | undefined | null
export interface DecodedJid { user: string; server: string; device?: number }
export interface ProtocolCodec {
    jidDecode(jid: Jid): DecodedJid | undefined
    jidNormalizedUser(jid: Jid): string
    isJidGroup(jid: Jid): boolean | undefined
    isJidStatusBroadcast(jid: Jid): boolean | undefined
    isLidUser(jid: Jid): boolean | undefined
    areJidsSameUser(a: Jid, b: Jid): boolean
    getContentType(message: MessageBody | undefined | null): string | undefined
    normalizeMessageContent(message: MessageBody | undefined | null): MessageBody | undefined
    generateMessageIDV2(user?: string): string
    downloadMediaMessage(message: MessageEnvelope, type: 'stream' | 'buffer', options: object, context: { reuploadRequest: (message: MessageEnvelope) => Promise<unknown>; logger: Logger }): Promise<unknown>
    pinTypes: { PIN_FOR_ALL: number; UNPIN_FOR_ALL: number }
}
const decode = (jid: Jid): DecodedJid | undefined => {
    if (typeof jid !== 'string') return undefined
    const match = /^([^@:_]+)(?:_(\d+))?(?::(\d+))?@([^@]+)$/.exec(jid)
    if (!match) return undefined
    return { user: match[1], server: match[4], device: match[3] ? Number(match[3]) : undefined }
}
const normalize = (jid: Jid) => {
    const decoded = decode(jid)
    return decoded ? `${decoded.user}@${decoded.server === 'c.us' ? 's.whatsapp.net' : decoded.server}` : ''
}
export let jidDecode: ProtocolCodec['jidDecode'] = decode
export let jidNormalizedUser: ProtocolCodec['jidNormalizedUser'] = normalize
export let isJidGroup: ProtocolCodec['isJidGroup'] = jid => typeof jid === 'string' && jid.endsWith('@g.us')
export let isJidStatusBroadcast: ProtocolCodec['isJidStatusBroadcast'] = jid => jid === 'status@broadcast'
export let isLidUser: ProtocolCodec['isLidUser'] = jid => typeof jid === 'string' && jid.endsWith('@lid')
export let areJidsSameUser: ProtocolCodec['areJidsSameUser'] = (a, b) => {
    const first = decode(a), second = decode(b)
    return !!first && !!second && first.user === second.user
}
export let getContentType: ProtocolCodec['getContentType'] = message => Object.keys(message ?? {}).find(key => key === 'conversation' || key === 'reactionMessage' || key === 'extendedTextMessage')
export let normalizeMessageContent: ProtocolCodec['normalizeMessageContent'] = message => message ?? undefined
export let generateMessageIDV2: ProtocolCodec['generateMessageIDV2'] = () => randomBytes(16).toString('hex')
export let downloadMediaMessage: ProtocolCodec['downloadMediaMessage'] = async () => { throw new Error('Media download requires a native transport') }
export let pinTypes: ProtocolCodec['pinTypes'] = { PIN_FOR_ALL: 1, UNPIN_FOR_ALL: 2 }

/** @internal Legacy entry installs native codecs, never native types. */
export function installNativeProtocol(codec: ProtocolCodec): void {
    ;({ jidDecode, jidNormalizedUser, isJidGroup, isJidStatusBroadcast, isLidUser, areJidsSameUser, getContentType, normalizeMessageContent, generateMessageIDV2, downloadMediaMessage, pinTypes } = codec)
}
