// Immutable helpers for Yabai-owned WhatsApp message shapes.
import { randomBytes } from 'node:crypto'
import type { MessageBody } from './types.js'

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
export const jidDecode: ProtocolCodec['jidDecode'] = decode
export const jidNormalizedUser: ProtocolCodec['jidNormalizedUser'] = normalize
export const isJidGroup: ProtocolCodec['isJidGroup'] = jid => typeof jid === 'string' && jid.endsWith('@g.us')
export const isJidStatusBroadcast: ProtocolCodec['isJidStatusBroadcast'] = jid => jid === 'status@broadcast'
export const isLidUser: ProtocolCodec['isLidUser'] = jid => typeof jid === 'string' && jid.endsWith('@lid')
export const areJidsSameUser: ProtocolCodec['areJidsSameUser'] = (a, b) => {
    const first = decode(a), second = decode(b)
    return !!first && !!second && normalize(a) === normalize(b)
}
export const getContentType: ProtocolCodec['getContentType'] = message => Object.keys(message ?? {}).find(key => key === 'conversation' || key.endsWith('Message'))
export const normalizeMessageContent: ProtocolCodec['normalizeMessageContent'] = message => message ?? undefined
export const generateMessageIDV2: ProtocolCodec['generateMessageIDV2'] = () => randomBytes(16).toString('hex')
export const pinTypes = Object.freeze({ PIN_FOR_ALL: 1, UNPIN_FOR_ALL: 2 })
