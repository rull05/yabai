/** Yabai-owned WhatsApp compatibility types. These describe only the fields
 * consumed by core, not the entire protobuf or native socket API. */
import type { Readable } from 'node:stream'
import type { Logger } from '../types/yabai.js'
import type { TransportParticipantAction, TransportGroupSetting, TransportInteractive } from './contract.js'

export interface MessageKey {
    remoteJid?: string | null
    remoteJidAlt?: string | null
    participant?: string | null
    participantAlt?: string | null
    id?: string | null
    fromMe?: boolean | null
}
export interface MessageContextInfo {
    quotedMessage?: MessageBody | null
    stanzaId?: string | null
    participant?: string | null
    mentionedJid?: string[] | null
}
export interface MessagePart {
    text?: string | null
    caption?: string | null
    mimetype?: string | null
    isAnimated?: boolean | null
    viewOnce?: boolean | null
    contextInfo?: MessageContextInfo | null
    key?: MessageKey | null
    selectedButtonId?: string | null
    selectedId?: string | null
    singleSelectReply?: { selectedRowId?: string | null } | null
    nativeFlowResponseMessage?: { paramsJson?: string | null; name?: string | null } | null
    message?: MessageBody | null
}
export interface ProtocolMessage { type?: number | null; key?: MessageKey | null; editedMessage?: MessageBody | null }
export interface MessageBody {
    conversation?: string | null
    extendedTextMessage?: MessagePart | null
    imageMessage?: MessagePart | null
    videoMessage?: MessagePart | null
    audioMessage?: MessagePart | null
    documentMessage?: MessagePart | null
    stickerMessage?: MessagePart | null
    listResponseMessage?: MessagePart | null
    buttonsResponseMessage?: MessagePart | null
    templateButtonReplyMessage?: MessagePart | null
    interactiveResponseMessage?: MessagePart | null
    messageContextInfo?: MessagePart | null
    reactionMessage?: MessagePart | null
    ephemeralMessage?: MessagePart | null
    viewOnceMessage?: MessagePart | null
    viewOnceMessageV2?: MessagePart | null
    viewOnceMessageV2Extension?: MessagePart | null
    documentWithCaptionMessage?: MessagePart | null
    protocolMessage?: ProtocolMessage | null
}
export interface MessageEnvelope {
    key: MessageKey
    message?: MessageBody | null
    participant?: string | null
    pushName?: string | null
    /** Native timestamps are opaque; core does not interpret them. */
    messageTimestamp?: unknown
}
export interface GroupParticipantData {
    id: string
    lid?: string | null
    phoneNumber?: string | null
    admin?: 'admin' | 'superadmin' | null
}
export interface GroupMetadata {
    id: string
    subject: string
    owner?: string
    announce?: boolean
    participants: GroupParticipantData[]
}
export type MediaSource = Buffer | { url: string | URL } | { stream: Readable }
export interface MessageSendOptions {
    quoted?: MessageEnvelope | null
    to?: string
    [extension: string]: unknown
}
export interface MessageRelayOptions {
    [extension: string]: unknown
}
/** Known send fields are typed. Native-only payload extensions are opaque. */
export interface MessageContent {
    text?: string
    caption?: string
    interactive?: TransportInteractive
    mentions?: string[]
    image?: MediaSource
    video?: MediaSource
    audio?: MediaSource
    sticker?: MediaSource
    document?: MediaSource
    mimetype?: string
    fileName?: string
    edit?: MessageKey
    delete?: MessageKey
    react?: { key: MessageKey; text: string }
    pin?: MessageKey
    type?: number
    time?: number
    [extension: string]: unknown
}
/** The shared connection surface. It deliberately does not promise native SDK methods. */
export interface RuntimeConnection {
    user?: { id: string; lid?: string | null }
    logger: Logger
    sendMessage(jid: string, content: MessageContent, options?: MessageSendOptions): Promise<MessageEnvelope | undefined>
    relayMessage(jid: string, message: MessageBody, options: MessageRelayOptions): Promise<unknown>
    updateMediaMessage(message: MessageEnvelope): Promise<unknown>
    groupMetadata(jid: string): Promise<GroupMetadata>
    groupParticipantsUpdate(jid: string, participants: string[], action: TransportParticipantAction): Promise<unknown>
    groupSettingUpdate(jid: string, setting: TransportGroupSetting): Promise<void>
    groupInviteCode(jid: string): Promise<string | undefined>
}
export interface RuntimeConnectionLifecycle {
    connection: RuntimeConnection | null
    connect(callback?: (connection: RuntimeConnection) => void): Promise<void>
    disconnect(error?: Error): Promise<void>
}
