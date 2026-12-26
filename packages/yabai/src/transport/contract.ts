import type { Readable } from 'node:stream'
import type { MediaSource } from './types.js'

/** A normalized WhatsApp user identity. IDs use canonical PN or LID JIDs. */
export interface TransportIdentity {
    readonly id: string
    readonly phone?: string
}
export type TransportMediaKind = 'image' | 'video' | 'audio' | 'sticker' | 'document'
export interface TransportMedia {
    readonly kind: TransportMediaKind
    /** Opaque adapter-owned reference, not a URL to fetch from core. */
    readonly id: string
    readonly mimetype?: string
    readonly fileName?: string
    readonly animated?: boolean
    readonly viewOnce?: boolean
}
export interface TransportSelection {
    readonly kind: 'button' | 'list'
    readonly id: string
}
export interface TransportMessageSnapshot {
    readonly id: string
    readonly sender: TransportIdentity
    /** Text, caption, or the selection ID when representing an interactive response. */
    readonly text: string
    readonly fromMe?: boolean
    readonly pushName?: string
    readonly media?: TransportMedia
    readonly selection?: TransportSelection
}
export interface TransportMessage extends TransportMessageSnapshot {
    readonly chatId: string
    readonly mentions?: readonly string[]
    /** A one-level snapshot from the same chat. */
    readonly quoted?: TransportMessageSnapshot
}
export interface TransportReaction extends Pick<TransportMessage, 'id' | 'chatId' | 'sender' | 'fromMe' | 'pushName' | 'text'> {
    readonly targetId: string
}
export interface TransportParticipant extends TransportIdentity {
    readonly role: 'member' | 'admin' | 'superadmin'
}
export interface TransportGroup {
    readonly id: string
    readonly subject: string
    readonly announce?: boolean
    readonly participants: readonly TransportParticipant[]
}
export interface TransportDelivery {
    readonly chatId: string
    readonly quoteId?: string
    readonly mentions?: readonly string[]
}
export interface TransportText extends TransportDelivery { readonly text: string }
export interface TransportMediaSend extends TransportDelivery {
    readonly kind: TransportMediaKind
    readonly source: MediaSource
    readonly caption?: string
    readonly mimetype?: string
    readonly fileName?: string
}
export interface TransportInteractive {
    readonly kind: 'button' | 'list'
    readonly text: string
    readonly choices: readonly { readonly id: string; readonly title: string }[]
}
export type TransportInteractiveSend = TransportDelivery & TransportInteractive
export interface TransportMessageTarget {
    readonly chatId: string
    readonly messageId: string
    readonly fromMe: boolean
    readonly participantId?: string
}
export type TransportMutation = TransportMessageTarget & (
    { readonly kind: 'edit'; readonly text: string; readonly mentions?: readonly string[] } |
    { readonly kind: 'delete' } |
    { readonly kind: 'reaction'; readonly text: string } |
    { readonly kind: 'pin'; readonly duration: 86400 | 604800 | 2592000 } |
    { readonly kind: 'unpin' }
)
export interface TransportForward {
    readonly source: TransportMessageTarget
    readonly chatId: string
}
export interface TransportMediaDownload {
    readonly chatId: string
    readonly messageId: string
    readonly media: TransportMedia
    readonly mode: 'buffer' | 'stream'
}
export interface TransportReceipt { readonly id: string }
export interface TransportMediaReceipt extends TransportReceipt {
    /** Optional reference for downloading the sent media. */
    readonly mediaId?: string
}
export type TransportParticipantAction = 'add' | 'remove' | 'promote' | 'demote'
export type TransportGroupSetting = 'announcement' | 'not_announcement' | 'locked' | 'unlocked'
export interface TransportIngress {
    receive(message: TransportMessage): Promise<void>
    receiveBatch(messages: readonly TransportMessage[]): Promise<void>
    reaction(reaction: TransportReaction): void
    invalidateGroup(chatId: string): void
    /** Flush all group snapshots when the backend reconnects inside the same app run. */
    invalidateGroups?(): void
    membership(chatId: string, action: 'add' | 'remove', participants: readonly string[]): void
}
/** Trusted transport implementation. Start must resolve when ready; do not await
 * ingress from inside start. All ingress callbacks expire when stop begins.
 * Optional operations must throw on failure; never report unsupported work as success. */
export interface TransportAdapter {
    readonly name: string
    /** Authenticated account identity; available after start resolves, stable until stop. */
    readonly identity: TransportIdentity
    start(ingress: TransportIngress): Promise<void>
    stop(error?: Error): Promise<void>
    sendText(message: TransportText): Promise<TransportReceipt>
    sendMedia?(message: TransportMediaSend): Promise<TransportMediaReceipt>
    downloadMedia?(request: TransportMediaDownload): Promise<Buffer | Readable>
    sendInteractive?(message: TransportInteractiveSend): Promise<TransportReceipt>
    mutateMessage?(request: TransportMutation): Promise<TransportReceipt>
    forwardMessage?(request: TransportForward): Promise<TransportReceipt>
    groupMetadata?(chatId: string): Promise<TransportGroup>
    groupParticipantsUpdate?(chatId: string, participants: readonly string[], action: TransportParticipantAction): Promise<void>
    groupSettingUpdate?(chatId: string, setting: TransportGroupSetting): Promise<void>
    groupInviteCode?(chatId: string): Promise<string | undefined>
}
export type TransportCapability = 'text' | 'mediaSend' | 'mediaDownload' | 'interactiveSend' | 'messageMutation' | 'forward' | 'groupMetadata' | 'groupParticipants' | 'groupSettings' | 'groupInvite'
export type TransportInfo = Readonly<{ name: string; capabilities: readonly TransportCapability[] }>
export class TransportUnsupportedError extends Error {
    constructor(readonly operation: string) {
        super(`Transport does not support ${operation}`)
        this.name = 'TransportUnsupportedError'
    }
}

export class IngressBatchLimitError extends RangeError {
    constructor(readonly size: number, readonly limit: number) {
        super(`Transport batch size ${size} exceeds the ingress limit of ${limit}`)
        this.name = 'IngressBatchLimitError'
    }
}

export type * from './types.js'
