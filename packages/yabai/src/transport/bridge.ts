import { Readable } from 'node:stream'
import { mediaFields, normalizedContent } from './envelope.js'
import { pinTypes } from './protocol.js'
import type { MessageEnvelope, RuntimeConnection, RuntimeConnectionLifecycle, GroupMetadata, MessageContent, MessageKey, MessageSendOptions, MediaSource } from './types.js'
import type { Yabai } from '../yabai/yabai.js'
import { conversations } from '../conversation.js'
import { watchBatch } from './batch.js'
import { TransportUnsupportedError, TransportError, inspectTransport, type TransportStatus, type TransportSessionUpdate, type TransportAdapter, type TransportIdentity, type TransportMessage, type TransportReaction, type TransportGroup, type TransportInfo, type TransportIngress, type TransportParticipantAction, type TransportGroupSetting,
    type TransportInteractive, type TransportMedia, type TransportMediaKind, type TransportMutation,
    type TransportDelivery, type TransportMessageTarget, type TransportSelection,
} from './contract.js'

const user = /^\d+@(s\.whatsapp\.net|lid)$/
const phone = /^\d+@s\.whatsapp\.net$/
const group = /^\d+(?:-\d+)?@g\.us$/
const validId = (id: unknown): id is string => typeof id === 'string' && id.length > 0 && id.length <= 256 && !/[\x00-\x1f\x7f]/.test(id)
function identity(value: TransportIdentity): TransportIdentity {
    if (!value || typeof value.id !== 'string' || !user.test(value.id) || (value.phone !== undefined && (typeof value.phone !== 'string' || !phone.test(value.phone) || (phone.test(value.id) && value.id !== value.phone)))) throw new TypeError('Invalid transport identity')
    return Object.freeze({ id: value.id, ...(value.phone !== undefined ? { phone: value.phone } : {}) })
}
function groupId(value: string): string {
    if (typeof value !== 'string' || !group.test(value)) throw new TypeError('Invalid transport group identity')
    return value
}
function chatId(value: string): string {
    if (typeof value !== 'string' || !(group.test(value) || user.test(value))) throw new TypeError('Invalid transport chat identity')
    return value
}
function messageId(value: string): string {
    if (!validId(value)) throw new TypeError('Invalid transport message ID')
    return value
}
function mentions(ids: readonly string[] | undefined): string[] | undefined {
    if (ids === undefined) return
    if (!Array.isArray(ids)) throw new TypeError('Invalid transport mentions')
    return Array.from(ids, id => {
        if (typeof id !== 'string' || !user.test(id)) throw new TypeError('Invalid transport mentions')
        return id
    })
}

function media(value: TransportMedia): TransportMedia {
    if (!value || !Object.hasOwn(mediaFields, value.kind) ||
        (value.mimetype !== undefined && typeof value.mimetype !== 'string') ||
        (value.fileName !== undefined && typeof value.fileName !== 'string') ||
        (value.animated !== undefined && typeof value.animated !== 'boolean') ||
        (value.viewOnce !== undefined && typeof value.viewOnce !== 'boolean')) throw new TypeError('Invalid transport media')
    const { kind, mimetype, fileName, animated, viewOnce } = value
    return Object.freeze({ kind, id: messageId(value.id), mimetype, fileName, animated, viewOnce })
}

function selection(value: TransportSelection): TransportSelection {
    if (!value || (value.kind !== 'button' && value.kind !== 'list')) throw new TypeError('Invalid transport selection')
    return Object.freeze({ kind: value.kind, id: messageId(value.id) })
}

function interactive(value: TransportInteractive): TransportInteractive {
    if (!value || (value.kind !== 'button' && value.kind !== 'list') || typeof value.text !== 'string' ||
        !Array.isArray(value.choices) || !value.choices.length) throw new TypeError('Invalid transport interactive message')
    const ids = new Set<string>()
    const choices = Array.from(value.choices, choice => {
        const id = messageId(choice?.id)
        if (ids.has(id) || typeof choice.title !== 'string' || !choice.title.trim()) throw new TypeError('Invalid transport interactive choice')
        ids.add(id)
        return { id, title: choice.title }
    })
    return { kind: value.kind, text: value.text, choices }
}

function mediaSource(value: MediaSource): MediaSource {
    if (Buffer.isBuffer(value)) return value
    if (value && typeof value === 'object') {
        if ('url' in value && (typeof value.url === 'string' || value.url instanceof URL)) return { url: value.url }
        if ('stream' in value && value.stream instanceof Readable) return { stream: value.stream }
    }
    throw new TypeError('Invalid transport media source')
}

function onlyFields(value: object, fields: readonly string[]): boolean {
    return Object.keys(value).every(key => fields.includes(key))
}

function target(jid: string, key: MessageKey): TransportMessageTarget {
    if (!key || key.remoteJid !== jid) throw new TransportUnsupportedError('cross-chat message mutation')
    const participantId = key.participant
    if (group.test(jid) && (typeof participantId !== 'string' || !user.test(participantId))) {
        throw new TypeError('Invalid transport target participant')
    }
    return { chatId: jid, messageId: messageId(key.id!), fromMe: key.fromMe === true,
        ...(group.test(jid) && participantId ? { participantId } : {}) }
}

function groupWire(value: TransportGroup, expected: string): GroupMetadata {
    if (!value || value.id !== expected || typeof value.subject !== 'string' || !Array.isArray(value.participants) || (value.announce !== undefined && typeof value.announce !== 'boolean')) throw new TypeError('Invalid transport group metadata')
    const seen = new Set<string>()
    const participants = value.participants.map(p => {
        const normalized = identity(p)
        if (p.role !== 'member' && p.role !== 'admin' && p.role !== 'superadmin') throw new TypeError('Invalid transport participant role')
        for (const id of new Set([normalized.id, ...(normalized.phone ? [normalized.phone] : [])])) {
            if (seen.has(id)) throw new TypeError('Duplicate transport participant identity')
            seen.add(id)
        }
        return { id: normalized.id, lid: normalized.id.endsWith('@lid') ? normalized.id : undefined, phoneNumber: normalized.phone, admin: p.role === 'member' ? null : p.role }
    })
    return { id: expected, subject: value.subject, announce: value.announce, participants }
}
export function createTransportBridge(app: Yabai<any, any>, adapter: TransportAdapter, invalidate: (jid?: string) => void): { connection: RuntimeConnectionLifecycle; info: TransportInfo; readonly status: TransportStatus } {
    const info = inspectTransport(adapter)
    let account: TransportIdentity | undefined
    function getBot(): TransportIdentity {
        if (!account) throw new Error('Transport identity is not available before startup')
        return account
    }
    let status: TransportStatus = Object.freeze({ state: 'idle' })
    function publish(next: TransportStatus): void {
        if (status.state === next.state && status.code === next.code) return
        status = Object.freeze({ ...next })
        try { app.emit('transport.state', status) }
        catch (err) { app.logger.error({ err }, 'Transport state listener failed') }
    }
    function assertReady(): void {
        if (!started || status.state !== 'ready') throw new TransportError('NOT_READY', 'Transport is not connected')
    }
    let epoch = 0, revision = 0, pending: Promise<void> | undefined, stopping: Promise<void> | undefined
    let started = false, failedStop = false
    function assertGeneration(generation: number): void {
        if (!started || status.state !== 'ready' || generation !== revision) throw new TransportError('NOT_READY', 'Transport changed during operation')
    }

    function wire(input: TransportMessage, generation: number, sentMedia?: Pick<TransportMedia, 'kind' | 'mimetype'>): MessageEnvelope {
        const bot = getBot()
        const id = messageId(input.id), chat = chatId(input.chatId), sender = identity(input.sender)
        if (typeof input.text !== 'string' || (input.fromMe !== undefined && typeof input.fromMe !== 'boolean') ||
            (input.pushName !== undefined && typeof input.pushName !== 'string')) throw new TypeError('Invalid transport message')
        const own = input.fromMe === true
        if (own && (sender.id !== bot.id || sender.phone !== bot.phone)) throw new TypeError('Invalid outgoing sender identity')
        const isBot = sender.id === bot.id || sender.phone === bot.id ||
            (bot.phone !== undefined && (sender.id === bot.phone || sender.phone === bot.phone))
        if (!own && isBot) throw new TypeError('Invalid incoming sender identity')
        const inGroup = group.test(chat)
        if (!inGroup && !own && chat !== sender.id && chat !== sender.phone) throw new TypeError('Private chat and sender identity disagree')
        const attached = input.media === undefined ? undefined : media(input.media)
        const selected = input.selection === undefined ? undefined : selection(input.selection)
        if (attached && selected) throw new TypeError('Transport message cannot have both media and a selection')
        const quoted = input.quoted === undefined ? undefined : wire({ ...input.quoted, chatId: chat, quoted: undefined, mentions: undefined }, generation)
        const mentioned = mentions(input.mentions)
        const kind = attached?.kind ?? sentMedia?.kind
        const text = selected?.id ?? input.text
        const type = kind ? mediaFields[kind] : selected ? (selected.kind === 'button' ? 'buttonsResponseMessage' : 'listResponseMessage') : mentioned?.length || quoted ? 'extendedTextMessage' : 'conversation'
        const contextInfo = mentioned?.length ? { mentionedJid: mentioned } : undefined
        const message = type === 'conversation' ? { conversation: text }
            : { [type]: { text, caption: kind ? text : undefined, mimetype: attached?.mimetype ?? sentMedia?.mimetype,
                viewOnce: attached?.viewOnce, isAnimated: attached?.animated, contextInfo,
                ...(selected?.kind === 'button' ? { selectedButtonId: text } : {}),
                ...(selected?.kind === 'list' ? { singleSelectReply: { selectedRowId: text } } : {}), } }
        const envelope: MessageEnvelope = {
            key: { id, remoteJid: chat, fromMe: own, ...(inGroup ? { participant: sender.id, participantAlt: sender.phone }
                : { remoteJidAlt: !own ? (sender.id === chat ? sender.phone : sender.id) : undefined }) },
            message,
            pushName: input.pushName,
        }
        normalizedContent.set(envelope, { type, text, mimetype: attached?.mimetype ?? sentMedia?.mimetype, media: attached, selection: selected, quoted,
            ...(adapter.forwardMessage && !attached?.viewOnce ? { async forward(destination) {
                assertGeneration(generation)
                const receipt = await adapter.forwardMessage!({
                    source: { chatId: chat, messageId: id, fromMe: own, ...(inGroup ? { participantId: sender.id } : {}) },
                    chatId: chatId(destination),
                })
                assertGeneration(generation)
                // The copy gets a new message ID. The original media reference is not reused.
                return wire({ id: receipt.id, chatId: destination, sender: bot, fromMe: true, text }, generation, kind ? { kind, mimetype: attached?.mimetype ?? sentMedia?.mimetype } : undefined)
            } } : {}),
            ...(attached && adapter.downloadMedia ? { async download(mode) {
                assertGeneration(generation)
                const result = await adapter.downloadMedia!({ chatId: chat, messageId: id, media: attached, mode })
                if (!started || status.state !== 'ready' || generation !== revision) {
                    if (result instanceof Readable) result.destroy()
                    assertGeneration(generation)
                }
                return result
            } } : {}),
        })
        return envelope
    }

    async function mutate(jid: string, content: MessageContent, opts: MessageSendOptions | undefined): Promise<MessageEnvelope> {
        if (opts?.quoted) throw new TransportUnsupportedError('quote on a message mutation')
        let mutation: TransportMutation
        if (content.edit && typeof content.text === 'string' && onlyFields(content, ['edit', 'text', 'mentions'])) {
            mutation = { ...target(jid, content.edit), kind: 'edit', text: content.text, mentions: mentions(content.mentions) }
            if (!mutation.fromMe) throw new TypeError('Cannot edit another sender’s message')
        } else if (content.delete && onlyFields(content, ['delete'])) {
            mutation = { ...target(jid, content.delete), kind: 'delete' }
        } else if (content.react && typeof content.react.text === 'string' && onlyFields(content, ['react'])) {
            mutation = { ...target(jid, content.react.key), kind: 'reaction', text: content.react.text }
        } else if (content.pin && onlyFields(content, ['pin', 'type', 'time'])) {
            const selected = target(jid, content.pin)
            const duration = content.time
            if (content.type === pinTypes.PIN_FOR_ALL && (duration === 86400 || duration === 604800 || duration === 2592000)) {
                mutation = { ...selected, kind: 'pin', duration }
            } else if (content.type === pinTypes.UNPIN_FOR_ALL && duration === undefined) {
                mutation = { ...selected, kind: 'unpin' }
            } else throw new TypeError('Invalid transport pin request')
        } else throw new TransportUnsupportedError('message mutation payload')
        if (!adapter.mutateMessage) throw new TransportUnsupportedError(mutation.kind)
        const generation = revision
        const receipt = await adapter.mutateMessage(mutation)
        assertGeneration(generation)
        return wire({ id: receipt.id, chatId: jid, sender: getBot(), text: mutation.kind === 'edit' ? mutation.text : '', fromMe: true }, generation)
    }
    const facade = {
        get user() { const bot = getBot(); return { id: bot.phone ?? bot.id, lid: bot.id } },
        get logger() { return app.logger },
        async sendMessage(jid: string, content: MessageContent, opts?: MessageSendOptions) {
            assertReady()
            chatId(jid)
            if (!content || typeof content !== 'object') throw new TypeError('Invalid transport response')
            if (opts && !onlyFields(opts, ['quoted', 'to'])) throw new TransportUnsupportedError('native send options')
            if ('edit' in content || 'delete' in content || 'react' in content || 'pin' in content) return mutate(jid, content, opts)
            const quoted = opts?.quoted?.key
            if (quoted && quoted.remoteJid !== jid) throw new TransportUnsupportedError('cross-chat quote')
            const mentioned = mentions(content.mentions)
            const delivery: TransportDelivery = { chatId: jid,
                ...(quoted ? { quoteId: messageId(quoted.id!) } : {}), ...(mentioned?.length ? { mentions: mentioned } : {}) }
            const generation = revision
            const sent = (id: string, text: string, attached?: TransportMedia, snapshot?: Pick<TransportMedia, 'kind' | 'mimetype'>) => {
                assertGeneration(generation)
                return wire({ id, chatId: jid, sender: getBot(), text, fromMe: true, media: attached }, generation, snapshot)
            }
            if (typeof content.text === 'string' && onlyFields(content, ['text', 'mentions', 'isResponse'])) {
                const text = content.text
                return sent((await adapter.sendText({ ...delivery, text })).id, text)
            }
            if (content.interactive && onlyFields(content, ['interactive', 'mentions', 'isResponse'])) {
                if (!adapter.sendInteractive) throw new TransportUnsupportedError('interactive send')
                const request = interactive(content.interactive)
                return sent((await adapter.sendInteractive({ ...delivery, ...request })).id, request.text)
            }
            const kind = (Object.keys(mediaFields) as TransportMediaKind[]).find(field => field in content)
            if (!kind || !onlyFields(content, [kind, 'caption', 'mimetype', 'fileName', 'mentions', 'isResponse'])) throw new TransportUnsupportedError('response payload')
            if (!adapter.sendMedia) throw new TransportUnsupportedError('media send')
            const { caption, mimetype, fileName } = content
            if ([caption, mimetype, fileName].some(value => value !== undefined && typeof value !== 'string')) {
                throw new TypeError('Invalid transport media response')
            }
            const receipt = await adapter.sendMedia({ ...delivery, kind, source: mediaSource(content[kind]!), caption, mimetype, fileName })
            const attached = receipt.mediaId === undefined ? undefined : { id: receipt.mediaId, kind, mimetype, fileName }
            return sent(receipt.id, caption ?? '', attached, { kind, mimetype })
        },
        async groupMetadata(jid: string) {
            assertReady()
            if (!adapter.groupMetadata) throw new TransportUnsupportedError('groupMetadata')
            const generation = revision
            const snapshot = await adapter.groupMetadata(groupId(jid))
            assertGeneration(generation)
            return groupWire(snapshot, jid)
        },
        async groupParticipantsUpdate(jid: string, ids: string[], action: TransportParticipantAction) {
            assertReady()
            if (!adapter.groupParticipantsUpdate) throw new TransportUnsupportedError('groupParticipantsUpdate')
            if (!Array.isArray(ids) || ids.some(id => typeof id !== 'string' || !user.test(id)) || !['add','remove','promote','demote'].includes(action)) throw new TypeError('Invalid transport participant update')
            const generation = revision
            try {
                await adapter.groupParticipantsUpdate(groupId(jid), [...ids], action)
                assertGeneration(generation)
                return []
            } finally { if (generation === revision) invalidate(jid) }
        },
        async groupSettingUpdate(jid: string, setting: TransportGroupSetting) {
            assertReady()
            if (!adapter.groupSettingUpdate) throw new TransportUnsupportedError('groupSettingUpdate')
            if (!['announcement','not_announcement','locked','unlocked'].includes(setting)) throw new TypeError('Invalid transport group setting')
            const generation = revision
            try {
                await adapter.groupSettingUpdate(groupId(jid), setting)
                assertGeneration(generation)
            } finally { if (generation === revision) invalidate(jid) }
        },
        async groupInviteCode(jid: string) {
            assertReady()
            if (!adapter.groupInviteCode) throw new TransportUnsupportedError('groupInviteCode')
            const generation = revision
            const code = await adapter.groupInviteCode(groupId(jid))
            assertGeneration(generation)
            if (code !== undefined && (typeof code !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(code))) throw new TypeError('Invalid transport group invite code')
            return code
        },
    } satisfies RuntimeConnection
    const connection: RuntimeConnectionLifecycle = {
        connection: null,
        async connect(callback) {
            if (stopping || failedStop) throw new Error('Transport requires successful cleanup before restart')
            if (pending) return pending
            if (started) return
            const token = ++epoch
            ++revision
            invalidate()
            const active = () => started && status.state === 'ready' && token === epoch
            const ingress: TransportIngress = Object.freeze({
                connectionState(update: TransportSessionUpdate) {
                    if (!started || token !== epoch || status.state === 'failed') return
                    if (update.state === 'reconnecting' && status.state === 'ready') {
                        ++revision; invalidate(); publish({ state: 'reconnecting' })
                    } else if (update.state === 'ready' && status.state === 'reconnecting') {
                        invalidate(); publish({ state: 'ready' })
                    } else if (update.state === 'failed' && ['AUTHENTICATION', 'ACCOUNT_CHANGED', 'CONNECTION_LOST'].includes(update.code)) {
                        ++revision; invalidate(); publish({ state: 'failed', code: update.code })
                    }
                },
                async receive(message: TransportMessage) {
                    if (!active()) return
                    await app.handle(wire(message, revision), facade)
                },
                async receiveBatch(messages: readonly TransportMessage[]) {
                    if (!active()) return
                    app.checkIngressBatch(messages.length)
                    const generation = revision
                    const batch = messages.map(message => wire(message, generation))
                    const consumed = new Set<number>()
                    let index = 0
                    const scan = () => {
                        if (!active() || generation !== revision) return
                        for (let i = index + 1; i < batch.length; i++) if (!consumed.has(i) && conversations(app).deliver(batch[i])) consumed.add(i)
                    }
                    const unwatch = batch.length > 1 ? watchBatch(app, scan) : undefined
                    try { for (; index < batch.length && active() && generation === revision; index++) if (!consumed.has(index)) await app.handle(batch[index], facade) }
                    finally { unwatch?.() }
                },
                reaction(event: TransportReaction) {
                    if (!active()) return
                    const raw = wire(event, revision)
                    normalizedContent.set(raw, { type: 'reactionMessage', text: '' })
                    raw.message = { reactionMessage: { key: { remoteJid: event.chatId, id: messageId(event.targetId) }, text: event.text } }
                    conversations(app).deliver(raw)
                    app.emit('reaction', { chatId: event.chatId, messageId: event.targetId, text: event.text })
                },
                invalidateGroups() { if (active()) invalidate() },
                invalidateGroup(jid: string) { if (active()) invalidate(groupId(jid)) },
                membership(jid: string, action: 'add' | 'remove', participants: readonly string[]) {
                    if (!active()) return
                    groupId(jid)
                    if ((action !== 'add' && action !== 'remove') || !Array.isArray(participants) || participants.some(id => typeof id !== 'string' || !user.test(id))) throw new TypeError('Invalid transport membership event')
                    invalidate(jid)
                    app.emit(action === 'add' ? 'group.join' : 'group.leave', { chatId: jid, participantIds: [...participants] })
                },
            })
            const task = Promise.resolve().then(async () => {
                if (token !== epoch) return
                try {
                    publish({ state: 'connecting' })
                    await adapter.start(ingress)
                    if (token !== epoch) return
                    account = identity(adapter.identity)
                    started = true; connection.connection = facade
                    publish({ state: 'ready' })
                    app.emit('start', facade)
                } catch (error) {
                    if (token === epoch) {
                        ++epoch; ++revision; started = false; account = undefined; connection.connection = null; invalidate()
                        try { await adapter.stop() } catch (cleanup) { failedStop = true; publish({ state: 'failed', code: 'CLEANUP_FAILED' }); throw new AggregateError([error, cleanup], 'Transport startup and rollback failed') }
                        publish({ state: 'failed', code: error instanceof TransportError ? error.code : 'STARTUP_FAILED' })
                    }
                    throw error
                }
            })
            pending = task
            try { await task } finally { if (pending === task) pending = undefined }
            if (active() && callback) {
                try { await callback(facade) } catch (err) { app.logger.error({ err }, 'Transport connected callback failed') }
            }
        },
        async disconnect(error) {
            if (stopping) return stopping
            if (!pending && !started && !failedStop) return
            ++epoch; ++revision
            const previous = pending, wasStarted = started
            // Invalidate ingress now; keep outgoing calls available until normal app drain has completed.
            started = false; account = undefined; connection.connection = null
            const task = Promise.resolve().then(async () => {
                publish({ state: 'stopping' })
                try { await previous } catch { /* connect reports its own error */ }
                try { await adapter.stop(error); failedStop = false; publish({ state: 'stopped' }) }
                catch (err) { failedStop = true; publish({ state: 'failed', code: 'CLEANUP_FAILED' }); throw err }
                finally { invalidate(); if (wasStarted) app.emit('stop', undefined) }
            })
            stopping = task
            try { await task } finally { if (stopping === task) stopping = undefined }
        },
    }
    return { connection, info, get status() { return status } }
}
