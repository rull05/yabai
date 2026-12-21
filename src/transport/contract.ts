/** A normalized WhatsApp user identity. IDs use canonical PN or LID JIDs. */
export interface TransportIdentity {
    readonly id: string
    readonly phone?: string
}
export interface TransportMessage {
    readonly id: string
    readonly chatId: string
    readonly sender: TransportIdentity
    readonly text: string
    readonly fromMe?: boolean
    readonly pushName?: string
}
export interface TransportReaction extends Omit<TransportMessage, 'text'> {
    readonly targetId: string
    readonly text: string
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
export interface TransportText {
    readonly chatId: string
    readonly text: string
    readonly quoteId?: string
    readonly mentions?: readonly string[]
}
export type TransportParticipantAction = 'add' | 'remove' | 'promote' | 'demote'
export type TransportGroupSetting = 'announcement' | 'not_announcement' | 'locked' | 'unlocked'
export interface TransportIngress {
    receive(message: TransportMessage): Promise<void>
    receiveBatch(messages: readonly TransportMessage[]): Promise<void>
    reaction(reaction: TransportReaction): void
    invalidateGroup(chatId: string): void
    membership(chatId: string, action: 'add' | 'remove', participants: readonly string[]): void
}
/** Trusted transport implementation. Start must resolve when ready; do not await
 * ingress from inside start. All ingress callbacks expire when stop begins.
 * Optional operations must throw on failure; never report unsupported work as success. */
export interface TransportAdapter {
    readonly name: string
    readonly identity: TransportIdentity
    start(ingress: TransportIngress): Promise<void>
    stop(error?: Error): Promise<void>
    sendText(message: TransportText): Promise<{ readonly id: string }>
    groupMetadata?(chatId: string): Promise<TransportGroup>
    groupParticipantsUpdate?(chatId: string, participants: readonly string[], action: TransportParticipantAction): Promise<void>
    groupSettingUpdate?(chatId: string, setting: TransportGroupSetting): Promise<void>
    groupInviteCode?(chatId: string): Promise<string | undefined>
}
export type TransportCapability = 'text' | 'groupMetadata' | 'groupParticipants' | 'groupSettings' | 'groupInvite'
export type TransportInfo = Readonly<{ name: string; capabilities: readonly TransportCapability[] }>
export class TransportUnsupportedError extends Error {
    constructor(readonly operation: string) {
        super(`Transport does not support ${operation}`)
        this.name = 'TransportUnsupportedError'
    }
}

export type * from './types.js'
