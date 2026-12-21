import type { MessageEnvelope } from '../transport/types.js'
import { isJidGroup, jidNormalizedUser } from '../transport/protocol.js'

// Keep transport identity separate from the mutable message exposed to hooks.
const edited = new WeakSet<object>()
export function markEdited(message: object): void { edited.add(message) }

const userJid = /^\d+(?:_\d+)?(?::\d+)?@(s\.whatsapp\.net|lid)$/
const groupJid = /^\d+(?:-\d+)?@g\.us$/

function senderId(primary?: string | null, alternate?: string | null): string | undefined {
    if (typeof primary !== 'string' || !userJid.test(primary)) return
    if (!alternate) return jidNormalizedUser(primary)
    if (typeof alternate !== 'string' || !userJid.test(alternate)) return
    const first = jidNormalizedUser(primary)
    const second = jidNormalizedUser(alternate)
    if (first.endsWith('@lid') === second.endsWith('@lid') && first !== second) return
    return first.endsWith('@lid') ? second : first
}

export function ownerKey(message: MessageEnvelope): string | undefined {
    const key = message.key
    if (edited.has(message) || !key?.remoteJid || key.fromMe) return
    const group = isJidGroup(key.remoteJid)
    if (group && !groupJid.test(key.remoteJid)) return
    const sender = group
        ? senderId(key.participant ?? message.participant, key.participantAlt)
        : senderId(key.remoteJid, key.remoteJidAlt)
    if (sender) return JSON.stringify([group ? key.remoteJid : sender, sender])
}

type Source = { readonly owner?: string; readonly messageId?: string | null }
const sources = new WeakMap<object, Source>()

export function captureSource(target: object, message: MessageEnvelope): void {
    sources.set(target, { owner: ownerKey(message), messageId: message.key.id })
}

export function copySource(target: object, from: object): void {
    const source = sources.get(from)
    if (source) sources.set(target, source)
}

export function conversationSource(target: object): Source | undefined {
    return sources.get(target)
}
