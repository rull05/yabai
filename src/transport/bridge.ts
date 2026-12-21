import type { WAMessage, WASocket, GroupMetadata } from 'baileys'
import type { BaileysConnection } from '../types/index.js'
import type { Yabai } from '../yabai/yabai.js'
import { conversations } from '../conversation.js'
import { watchBatch } from './batch.js'
import { TransportUnsupportedError, type TransportAdapter, type TransportIdentity, type TransportMessage, type TransportReaction, type TransportGroup, type TransportInfo, type TransportCapability, type TransportIngress, type TransportParticipantAction, type TransportGroupSetting } from './contract.js'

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
function wire(message: TransportMessage, bot: TransportIdentity): WAMessage {
    const id = messageId(message.id), chat = chatId(message.chatId), sender = identity(message.sender)
    if (typeof message.text !== 'string' || (message.fromMe !== undefined && typeof message.fromMe !== 'boolean') || (message.pushName !== undefined && typeof message.pushName !== 'string')) throw new TypeError('Invalid transport text message')
    const own = message.fromMe === true
    if (own && (sender.id !== bot.id || sender.phone !== bot.phone)) throw new TypeError('Invalid outgoing sender identity')
    if (!own && (sender.id === bot.id || sender.phone === bot.id || (bot.phone && (sender.id === bot.phone || sender.phone === bot.phone)))) throw new TypeError('Invalid incoming sender identity')
    if (!group.test(chat) && !own && chat !== sender.id && chat !== sender.phone) throw new TypeError('Private chat and sender identity disagree')
    return {
        key: { id, remoteJid: chat, fromMe: own,
            ...(group.test(chat) ? { participant: sender.id, participantAlt: sender.phone } : { remoteJidAlt: !own ? (sender.id === chat ? sender.phone : sender.id) : undefined }) },
        message: { conversation: message.text }, pushName: message.pushName,
    } as WAMessage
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
    return { id: expected, subject: value.subject, announce: value.announce, participants } as GroupMetadata
}
export function createTransportBridge(app: Yabai<any, any>, adapter: TransportAdapter, invalidate: (jid?: string) => void): { connection: BaileysConnection; info: TransportInfo } {
    if (!adapter || typeof adapter.name !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(adapter.name) || typeof adapter.start !== 'function' || typeof adapter.stop !== 'function' || typeof adapter.sendText !== 'function') throw new TypeError('Invalid transport adapter')
    const bot = identity(adapter.identity)
    const caps: TransportCapability[] = ['text']
    for (const [method, capability] of [['groupMetadata', 'groupMetadata'], ['groupParticipantsUpdate', 'groupParticipants'], ['groupSettingUpdate', 'groupSettings'], ['groupInviteCode', 'groupInvite']] as const) {
        if (adapter[method] !== undefined && typeof adapter[method] !== 'function') throw new TypeError('Invalid transport capability')
        if (adapter[method]) caps.push(capability)
    }
    const info = Object.freeze({ name: adapter.name, capabilities: Object.freeze(caps) })
    let epoch = 0, pending: Promise<void> | undefined, stopping: Promise<void> | undefined
    let started = false, failedStop = false
    const facade = {
        user: { id: bot.phone ?? bot.id, lid: bot.id },
        get logger() { return app.logger },
        async sendMessage(jid: string, content: Record<string, unknown>, opts?: { quoted?: WAMessage | null; to?: string }) {
            if (!started) throw new Error('Transport is not connected')
            chatId(jid)
            if (!content || typeof content.text !== 'string' || Object.keys(content).some(k => k !== 'text' && k !== 'mentions' && k !== 'isResponse')) throw new TransportUnsupportedError('non-text response')
            if (opts && Object.keys(opts).some(k => k !== 'quoted' && k !== 'to')) throw new TransportUnsupportedError('native send options')
            const quoted = opts?.quoted?.key
            if (quoted && quoted.remoteJid !== jid) throw new TransportUnsupportedError('cross-chat quote')
            const mentions = content.mentions
            if (mentions !== undefined && (!Array.isArray(mentions) || mentions.some(x => typeof x !== 'string' || !user.test(x)))) throw new TypeError('Invalid transport mentions')
            const generation = epoch
            const sent = await adapter.sendText({ chatId: jid, text: content.text, ...(quoted ? { quoteId: messageId(quoted.id!) } : {}), ...(mentions?.length ? { mentions: [...mentions] } : {}) })
            if (!started || generation !== epoch) throw new Error('Transport changed during send')
            return wire({ id: messageId(sent.id), chatId: jid, sender: bot, text: content.text, fromMe: true }, bot)
        },
        async groupMetadata(jid: string) {
            if (!started) throw new Error('Transport is not connected')
            if (!adapter.groupMetadata) throw new TransportUnsupportedError('groupMetadata')
            return groupWire(await adapter.groupMetadata(groupId(jid)), jid)
        },
        async groupParticipantsUpdate(jid: string, ids: string[], action: TransportParticipantAction) {
            if (!started) throw new Error('Transport is not connected')
            if (!adapter.groupParticipantsUpdate) throw new TransportUnsupportedError('groupParticipantsUpdate')
            if (!Array.isArray(ids) || ids.some(id => typeof id !== 'string' || !user.test(id)) || !['add','remove','promote','demote'].includes(action)) throw new TypeError('Invalid transport participant update')
            try { await adapter.groupParticipantsUpdate(groupId(jid), [...ids], action); return [] } finally { invalidate(jid) }
        },
        async groupSettingUpdate(jid: string, setting: TransportGroupSetting) {
            if (!started) throw new Error('Transport is not connected')
            if (!adapter.groupSettingUpdate) throw new TransportUnsupportedError('groupSettingUpdate')
            if (!['announcement','not_announcement','locked','unlocked'].includes(setting)) throw new TypeError('Invalid transport group setting')
            try { await adapter.groupSettingUpdate(groupId(jid), setting) } finally { invalidate(jid) }
        },
        async groupInviteCode(jid: string) {
            if (!started) throw new Error('Transport is not connected')
            if (!adapter.groupInviteCode) throw new TransportUnsupportedError('groupInviteCode')
            return adapter.groupInviteCode(groupId(jid))
        },
        async relayMessage() { throw new TransportUnsupportedError('relayMessage') },
        async updateMediaMessage() { throw new TransportUnsupportedError('updateMediaMessage') },
    } as unknown as WASocket
    const connection: BaileysConnection = {
        connection: null,
        async connect(callback) {
            if (stopping || failedStop) throw new Error('Transport requires successful cleanup before restart')
            if (pending) return pending
            if (started) return
            const token = ++epoch
            invalidate()
            const active = () => started && token === epoch
            const ingress: TransportIngress = Object.freeze({
                async receive(message: TransportMessage) {
                    if (!active()) return
                    await app.handle(wire(message, bot), facade)
                },
                async receiveBatch(messages: readonly TransportMessage[]) {
                    if (!active()) return
                    const batch = messages.map(message => wire(message, bot))
                    const consumed = new Set<number>()
                    let index = 0
                    const scan = () => {
                        if (!active()) return
                        for (let i = index + 1; i < batch.length; i++) if (!consumed.has(i) && conversations(app).deliver(batch[i])) consumed.add(i)
                    }
                    const unwatch = batch.length > 1 ? watchBatch(app, scan) : undefined
                    try { for (; index < batch.length && active(); index++) if (!consumed.has(index)) await app.handle(batch[index], facade) }
                    finally { unwatch?.() }
                },
                reaction(event: TransportReaction) {
                    if (!active()) return
                    const raw = wire(event, bot)
                    raw.message = { reactionMessage: { key: { remoteJid: event.chatId, id: messageId(event.targetId) }, text: event.text } }
                    conversations(app).deliver(raw)
                    app.emit('reaction', { chatId: event.chatId, messageId: event.targetId, text: event.text })
                },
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
                    await adapter.start(ingress)
                    if (token !== epoch) return
                    started = true; connection.connection = facade
                    app.emit('start', facade)
                } catch (error) {
                    if (token === epoch) {
                        ++epoch; started = false; connection.connection = null; invalidate()
                        try { await adapter.stop() } catch (cleanup) { failedStop = true; throw new AggregateError([error, cleanup], 'Transport startup and rollback failed') }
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
            ++epoch
            const previous = pending, wasStarted = started
            // Invalidate ingress now; keep outgoing calls available until normal app drain has completed.
            started = false; connection.connection = null
            const task = Promise.resolve().then(async () => {
                try { await previous } catch { /* connect reports its own error */ }
                try { await adapter.stop(error); failedStop = false }
                catch (err) { failedStop = true; throw err }
                finally { invalidate(); if (wasStarted) app.emit('stop', undefined) }
            })
            stopping = task
            try { await task } finally { if (stopping === task) stopping = undefined }
        },
    }
    return { connection, info }
}
