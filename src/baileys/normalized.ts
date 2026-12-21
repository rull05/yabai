import type { Boom } from '@hapi/boom'
import { EventEmitter } from 'node:events'
import makeWASocket, { DisconnectReason, getContentType, jidNormalizedUser, normalizeMessageContent, type WAMessage, type WAMessageKey, type WASocket } from 'baileys'
import NodeCache from '@cacheable/node-cache'
import pino from 'pino'
import { buildAdapter, type Instance, type NativeAuthState } from './adapter.js'
import type { GroupMetadata } from '../transport/types.js'
import type { TransportAdapter, TransportIdentity, TransportIngress, TransportMessage } from '../transport/contract.js'

export interface BaileysTransportOptions {
    readonly auth: NativeAuthState | Promise<NativeAuthState>
    /** The expected identity of the already paired account. */
    readonly identity: TransportIdentity
    readonly startupTimeout?: number
    readonly pairing?: Instance['config']['pairing']
}

const user = /^\d+@(lid|s\.whatsapp\.net)$/
const deviceUser = /^\d+(?:_\d+)?(?::\d+)?@(lid|s\.whatsapp\.net|c\.us)$/
const group = /^\d+(?:-\d+)?@g\.us$/

function canonical(value?: string | null): string | undefined {
    return value && deviceUser.test(value) ? jidNormalizedUser(value) : undefined
}

function normalizeIdentity(id?: string | null, alt?: string | null): TransportIdentity | undefined {
    const primary = canonical(id)
    const alternate = canonical(alt)
    if (!primary || (alt && !alternate)) return
    if (!alternate || alternate === primary) return { id: primary }
    if (primary.endsWith('@lid') && alternate.endsWith('@s.whatsapp.net')) return { id: primary, phone: alternate }
    if (alternate.endsWith('@lid') && primary.endsWith('@s.whatsapp.net')) return { id: alternate, phone: primary }
}

function sender(key: WAMessageKey, bot: TransportIdentity): Pick<TransportMessage, 'id' | 'chatId' | 'sender' | 'fromMe'> | undefined {
    const jid = key.remoteJid
    if (!jid || !key.id || key.id.length > 256 || /[\x00-\x1f\x7f]/.test(key.id)) return
    const chatId = group.test(jid) ? jid : canonical(jid)
    if (!chatId) return
    const identity = key.fromMe ? bot : group.test(jid)
        ? normalizeIdentity(key.participant, key.participantAlt)
        : normalizeIdentity(jid, key.remoteJidAlt)
    if (identity) return { id: key.id, chatId, sender: identity, fromMe: key.fromMe === true }
}

function normalizeText(raw: WAMessage, bot: TransportIdentity): TransportMessage | undefined {
    const source = sender(raw.key, bot)
    if (!source || raw.message?.protocolMessage) return
    const content = normalizeMessageContent(raw.message)
    switch (getContentType(content)) {
        case 'conversation': return typeof content?.conversation === 'string' ? { ...source, text: content.conversation } : undefined
        case 'extendedTextMessage': {
            const message = content?.extendedTextMessage
            if (typeof message?.text !== 'string') return
            const mentions = message.contextInfo?.mentionedJid?.map(canonical).filter((id): id is string => id !== undefined)
            return { ...source, text: message.text, ...(mentions?.length ? { mentions } : {}) }
        }
        case 'buttonsResponseMessage': {
            const id = content?.buttonsResponseMessage?.selectedButtonId
            if (id) return { ...source, text: id, selection: { kind: 'button', id } }
            return
        }
        case 'listResponseMessage': {
            const id = content?.listResponseMessage?.singleSelectReply?.selectedRowId
            if (id) return { ...source, text: id, selection: { kind: 'list', id } }
            return
        }
    }
}

/** Opt-in Baileys transport using the same contract as external adapters. */
export function createBaileysTransport(options: BaileysTransportOptions, createSocket: typeof makeWASocket = makeWASocket): TransportAdapter {
    const bot = Object.freeze({ ...options.identity })
    if (!user.test(bot.id) || (bot.phone !== undefined &&
        (!/^\d+@s\.whatsapp\.net$/.test(bot.phone) || (!bot.id.endsWith('@lid') && bot.id !== bot.phone)))) {
        throw new TypeError('Invalid expected Baileys transport identity')
    }
    const timeout = options.startupTimeout ?? 120_000
    if (!Number.isInteger(timeout) || timeout < 1 || timeout > 300_000) throw new RangeError('Invalid Baileys startup timeout')
    const logger = pino()
    const instance: Instance = Object.assign(new EventEmitter(), {
        authState: options.auth,
        config: { pairing: options.pairing },
        caches: { groups: new NodeCache<GroupMetadata>() },
        handle() {},
        baileys: { connection: null, async connect() {}, async disconnect() {} },
        logger,
    })
    let ingress: TransportIngress | undefined
    let latest: WASocket | undefined
    let ready: WASocket | undefined
    let rejectStartup: ((error: Error) => void) | undefined
    const quoted = new Map<string, WAMessage>()
    const quoteKey = (chatId: string, id: string) => JSON.stringify([chatId, id])
    function remember(chatId: string, id: string, message: WAMessage): void {
        quoted.set(quoteKey(chatId, id), message)
        if (quoted.size > 1024) quoted.delete(quoted.keys().next().value!)
    }

    const connection = buildAdapter(instance, createSocket, (socket, active) => {
        latest = socket
        const receiver = ingress
        const connected = () => active() && ready === socket ? ingress : undefined
        socket.ev.on('connection.update', update => {
            if (latest !== socket || ingress !== receiver || update.connection !== 'close') return
            if (ready === socket) ready = undefined
            if ((update.lastDisconnect?.error as Boom | undefined)?.output?.statusCode === DisconnectReason.loggedOut) {
                rejectStartup?.(new Error('Baileys account logged out during startup'))
            }
        })
        socket.ev.on('messages.upsert', async event => {
            const receiver = connected()
            if (!receiver || event.type !== 'notify') return
            try {
                const messages = []
                for (const raw of event.messages) {
                    const message = normalizeText(raw, bot)
                    if (!message) continue
                    remember(message.chatId, message.id, raw)
                    messages.push(message)
                }
                if (messages.length) await receiver.receiveBatch(messages)
            } catch (err) { logger.error({ err }, 'Normalized Baileys message delivery failed') }
        })
        socket.ev.on('messages.reaction', entries => {
            for (const { key, reaction } of entries) {
                if (!reaction.key || !key?.id || key.remoteJid !== reaction.key.remoteJid) continue
                const source = sender(reaction.key, bot)
                if (!source) continue
                try { connected()?.reaction({ ...source, targetId: key.id, text: reaction.text ?? '' }) }
                catch (err) { logger.error({ err }, 'Normalized Baileys reaction delivery failed') }
            }
        })
        socket.ev.on('groups.update', entries => {
            for (const { id } of entries) if (id && group.test(id)) connected()?.invalidateGroup(id)
        })
        socket.ev.on('group-participants.update', event => {
            const receiver = connected()
            if (!receiver || !group.test(event.id)) return
            if (event.action === 'add' || event.action === 'remove') {
                const participants = event.participants.map(p => canonical(p.id)).filter((id): id is string => id !== undefined)
                receiver.membership(event.id, event.action, participants)
            } else receiver.invalidateGroup(event.id)
        })
    })

    function socket(): WASocket {
        if (!ready || (ready as unknown) !== connection.connection) throw new Error('Baileys transport is not connected')
        return ready
    }

    return {
        name: 'baileys',
        identity: bot,
        async start(receiver) {
            if (ingress) throw new Error('Baileys transport is already started')
            ingress = receiver
            let timer: ReturnType<typeof setTimeout> | undefined
            try {
                await new Promise<void>((resolve, reject) => {
                    rejectStartup = reject
                    timer = setTimeout(() => reject(new Error('Baileys transport startup timed out')), timeout)
                    void connection.connect(value => {
                        const candidate = value as unknown as WASocket
                        const ids = new Set([canonical(candidate.user?.id), canonical(candidate.user?.lid)])
                        if (!ids.has(bot.id) || (bot.phone && !ids.has(bot.phone))) {
                            reject(new Error('Connected Baileys account does not match the expected identity'))
                            // On reconnect the startup promise is already settled. Do not publish this socket.
                            void connection.disconnect().catch(err => logger.error({ err }, 'Baileys disconnect failed'))
                            return
                        }
                        if (ingress !== receiver) return
                        if (ready === candidate) return
                        quoted.clear()
                        ready = candidate
                        receiver.invalidateGroups?.()
                        resolve()
                    }).catch(reject)
                })
            } finally {
                clearTimeout(timer)
                if (ingress === receiver) rejectStartup = undefined
            }
        },
        async stop(error) {
            rejectStartup?.(new Error('Baileys transport startup stopped'))
            rejectStartup = undefined
            ingress = undefined
            latest = undefined
            ready = undefined
            quoted.clear()
            await connection.disconnect(error)
        },
        async sendText(request) {
            const current = socket()
            const original = request.quoteId === undefined ? undefined : quoted.get(quoteKey(request.chatId, request.quoteId))
            if (request.quoteId !== undefined && !original) throw new Error('Baileys quote is no longer available')
            const sent = await current.sendMessage(request.chatId, {
                text: request.text,
                ...(request.mentions?.length ? { mentions: [...request.mentions] } : {}),
            }, original ? { quoted: original } : undefined)
            if (socket() !== current) throw new Error('Baileys connection changed during send')
            if (!sent?.key.id) throw new Error('Baileys did not return a message ID')
            remember(request.chatId, sent.key.id, sent)
            return { id: sent.key.id }
        },
        async groupParticipantsUpdate(chatId, participants, action) {
            const current = socket()
            const result = await current.groupParticipantsUpdate(chatId, [...participants], action)
            if (socket() !== current) throw new Error('Baileys connection changed during participant update')
            // Baileys can return a successful RPC with failed per-participant results.
            if (result.length !== participants.length || result.some(item => item.status !== '200')) {
                throw new Error('Baileys rejected one or more participant updates')
            }
        },
        async groupSettingUpdate(chatId, setting) {
            const current = socket()
            await current.groupSettingUpdate(chatId, setting)
            if (socket() !== current) throw new Error('Baileys connection changed during group setting update')
        },
        async groupInviteCode(chatId) {
            const current = socket()
            const code = await current.groupInviteCode(chatId)
            if (socket() !== current) throw new Error('Baileys connection changed during group invite lookup')
            return code
        },
        async groupMetadata(chatId) {
            const current = socket()
            const metadata = await current.groupMetadata(chatId)
            if (socket() !== current) throw new Error('Baileys connection changed during metadata request')
            return { id: metadata.id, subject: metadata.subject, announce: metadata.announce,
                participants: metadata.participants.map(participant => {
                    const identity = normalizeIdentity(participant.id, participant.id.endsWith('@lid') ? participant.phoneNumber : participant.lid)
                    if (!identity || (participant.admin != null && participant.admin !== 'admin' && participant.admin !== 'superadmin')) {
                        throw new Error('Invalid Baileys group participant')
                    }
                    return { ...identity, role: participant.admin ?? 'member' }
                }),
            }
        },
    }
}
