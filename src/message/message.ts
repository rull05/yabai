import { captureSource, copySource } from './conversation-source.js'
import { traceSpan, traceDetail } from '../trace.js'
import { PassThrough, Readable, pipeline, type Transform } from 'node:stream'
import { normalizedContent } from '../transport/envelope.js'
import type { TransportMedia, TransportSelection } from '../transport/contract.js'

import type { MessageContent, MessageRelayOptions, MessageSendOptions, MessageBody, MessageEnvelope, RuntimeConnection } from '../transport/types.js'
import { areJidsSameUser, downloadMediaMessage, generateMessageIDV2, getContentType, isJidGroup, isLidUser, normalizeMessageContent, pinTypes } from '../transport/protocol.js'

import { DOWNLOADABLE_MESSAGE } from '../constants.js'
import type { Yabai } from '../yabai/yabai.js'
import {
  AnyYabaiMessage,
  IdEntry,
  MessageObjectKeys,
  Prettify,
  YabaiChat,
  YabaiMessageGenerationOpts,
  YabaiMessageKind,
  YabaiSender,
} from '../types/index.js'
import { parseMention } from '../utils/index.js'

import { TransportUnsupportedError } from '../transport/contract.js'
import { ContextUnavailableError } from '../command/prism.js'
import { GroupChat } from '../chat/group-chat.js'
import { PrivateChat } from '../chat/private-chat.js'
import { GroupSender } from '../participant/group-sender.js'
import { PrivateSender } from '../participant/private-sender.js'

import {
  getMessageText,
  getMimetype,
  isDownloadableType,
  isViewonce,
  TEXT_SETTERS,
} from './content-extractors.js'
import { getInnerMessage, getMentions, getContextInfo, parseChatId, parseSenderId } from './utils.js'

type DownloadType = 'buffer' | 'stream'
type DownloadResult<T extends DownloadType> = T extends 'buffer' ? Buffer : Transform

/** Internal lightweight routing envelope; no participant or quoted-message construction. */
export function readMessageEnvelope(webMessage: MessageEnvelope) {
  const normalized = normalizedContent.get(webMessage)
  if (normalized) return { message: webMessage.message!, text: normalized.text }
  const message = normalizeMessageContent(webMessage.message)!
  return { message, text: getMessageText(message) }
}
type Envelope = ReturnType<typeof readMessageEnvelope>
type MetadataLoader = (jid: string) => Promise<void>
const groupFields = ['chat', 'sender', 'quoted', 'mentions'] as const
type GroupField = typeof groupFields[number]
type HydratedGroup = Pick<AnyYabaiMessage, GroupField>
type DeferredGroup = {
  load: MetadataLoader
  resolve: () => Promise<HydratedGroup>
  getters: Map<GroupField, () => never>
}
const deferredGroups = new WeakMap<object, DeferredGroup>()

/** No asynchronous work for already hydrated or ordinary messages. */
export function hasDeferredGroupContext(message: object): boolean { return deferredGroups.has(message) }

export function prepareGroupContext(message: object): Promise<void> | undefined {
  const state = deferredGroups.get(message)
  if (!state) return
  return traceSpan('context', () => {
    traceDetail('full')
    return state.resolve().then(full => {
      for (const field of groupFields) {
        // Preserve explicit overrides made on a clone; never invoke a lazy getter.
        if (Object.getOwnPropertyDescriptor(message, field)?.get !== state.getters.get(field)) continue
        Object.defineProperty(message, field, { value: full[field], writable: true, enumerable: true, configurable: true })
      }
      deferredGroups.delete(message)
    })
  })
}

export class YabaiMessage<const Kind extends YabaiMessageKind = 'private'> {
  public readonly kind: Kind

  webMessage: MessageEnvelope
  message: MessageBody
  chat!: YabaiChat<Kind>
  sender!: YabaiSender<Kind>
  key: MessageEnvelope['key']

  quoted!: AnyYabaiMessage | null
  msg: ReturnType<typeof getInnerMessage>
  mimetype: string
  type: MessageObjectKeys | 'conversation'
  mentions!: YabaiSender<YabaiMessageKind>[]
  isViewonce: boolean
  text: string

  protected _conn: RuntimeConnection
  protected _yabai: Yabai<any, any>

  private constructor(yabai: Yabai<any, any>, webMessage: MessageEnvelope, conn: RuntimeConnection, envelope?: Envelope, load?: MetadataLoader) {
    captureSource(this, webMessage)
    this.webMessage = webMessage
    this._conn = conn
    this._yabai = yabai

    const group = isJidGroup(webMessage.key.remoteJid!) === true
    const deferred = group && load !== undefined
    this.kind = (group ? 'group' : 'private') as Kind
    if (deferred) {
      const getters = new Map<GroupField, () => never>()
      let pending: Promise<HydratedGroup> | undefined
      const state: DeferredGroup = {
        load,
        getters,
        resolve: () => pending ??= (async () => {
          await load(webMessage.key.remoteJid!)
          const chat = this.buildChat()
          const sender = this.buildSender(chat, true)
          const quoted = this.parseQuoted(this.msg)
          const mentions = this.buildMentions(this.msg, chat)
          return { chat, sender, quoted, mentions }
        })(),
      }
      for (const field of groupFields) {
        const getter = () => { throw new ContextUnavailableError(field) }
        getters.set(field, getter)
        Object.defineProperty(this, field, {
          get: getter,
          set(value) { Object.defineProperty(this, field, { value, writable: true, enumerable: true, configurable: true }) },
          enumerable: true, configurable: true,
        })
      }
      deferredGroups.set(this, state)
    } else {
      this.chat = this.buildChat()
      this.sender = this.buildSender(this.chat, this.chat.isGroup())
    }

    const { message, text } = envelope ?? readMessageEnvelope(webMessage)
    const normalized = normalizedContent.get(webMessage)
    const type = normalized?.type ?? getContentType(message) as MessageObjectKeys
    const innerMessage = getInnerMessage(message!, type as MessageObjectKeys)

    this.message = message!
    this.type = (type || '') as MessageObjectKeys
    this.msg = innerMessage
    this.mimetype = normalized ? normalized.mimetype ?? '' : getMimetype(this.message)
    if (!deferred) {
      this.quoted = this.parseQuoted(innerMessage)
      this.mentions = this.getMentions(innerMessage)
    }
    this.isViewonce = isViewonce(this.type, this.message)
    this.text = text
    this.key = webMessage.key
  }

  clone(overrides?: Partial<YabaiMessage<Kind>>): YabaiMessage<Kind> {
    const cloned = Object.create(Object.getPrototypeOf(this))
    const deferred = deferredGroups.get(this)
    if (deferred) {
      Object.defineProperties(cloned, Object.getOwnPropertyDescriptors(this))
      deferredGroups.set(cloned, deferred)
      Object.assign(cloned, overrides)
    } else Object.assign(cloned, this, overrides)
    copySource(cloned, this)
    return cloned
  }

  static create(
    yabai: Yabai<any, any>,
    message: MessageEnvelope,
    conn: RuntimeConnection,
  ): YabaiMessage<'group'> | YabaiMessage<'private'> {
    return new YabaiMessage(yabai, message, conn) as AnyYabaiMessage
  }

  /** @internal Only dispatch may create an unhydrated group context. */
  static createDeferred(yabai: Yabai<any, any>, message: MessageEnvelope, conn: RuntimeConnection, load: MetadataLoader, envelope?: Envelope): AnyYabaiMessage {
    return new YabaiMessage(yabai, message, conn, envelope, load) as AnyYabaiMessage
  }


  serialize(): MessageEnvelope {
    const key: MessageEnvelope['key'] = {
      remoteJid: this.chat.id,
      id: this.webMessage.key?.id || generateMessageIDV2(this._conn.user?.id),
      fromMe: true,
      participant: this.isGroup() ? this.sender.id : undefined,
    }

    return {
      key,
      message: this.webMessage.message,
      messageTimestamp: Date.now(),
      pushName: this.sender.pushName,
    } as MessageEnvelope
  }

  setText(message: MessageBody, text: string) {
    this.text = text
    if (!message) return

    const setter = TEXT_SETTERS[this.type]
    if (setter) {
      setter(message, text)
      return message
    }

    this.type = 'conversation'
    return { conversation: text }
  }

  async resend(
    modify: Partial<{
      text: string
      viewOnce: boolean
    }> = {},
    options: Prettify<MessageRelayOptions & { to?: string }> = {},
  ) {
    if (this._yabai.transportInfo) {
      const forward = normalizedContent.get(this.webMessage)?.forward
      if (!forward || Object.keys(modify).length || Object.keys(options).some(key => key !== 'to')) {
        throw new TransportUnsupportedError('forward with these options')
      }
      return traceSpan('send', () => forward(options.to ?? this.webMessage.key.remoteJid!))
    }
    const target = this.clone()
    const serialized = target.serialize()

    if (modify.viewOnce === true) {
      // @ts-ignore
      serialized.message[target.type].viewOnce = true
    } else if (modify.viewOnce === false) {
      serialized.message = normalizeMessageContent(serialized.message)
      // @ts-ignore
      serialized.message[target.type].viewOnce = false
    }

    let to = this.chat.id
    if (options.to) to = options.to
    await traceSpan('send', () => this._conn.relayMessage(to, serialized.message!, options))
    return serialized
  }

  async pin(time: 86400 | 604800 | 2592000) {
    return await this.send({
      pin: this.webMessage.key,
      type: pinTypes.PIN_FOR_ALL,
      time,
    })
  }

  async unpin() {
    return await this.send({
      pin: this.webMessage.key,
      type: pinTypes.UNPIN_FOR_ALL,
    })
  }

  /** Metadata supplied by a normalized adapter; no native SDK objects. */
  get media(): TransportMedia | undefined { return normalizedContent.get(this.webMessage)?.media }
  get selection(): TransportSelection | undefined { return normalizedContent.get(this.webMessage)?.selection }

  isDownloadable(): boolean {
    const normalized = normalizedContent.get(this.webMessage)
    if (normalized) return normalized.download !== undefined
    return isDownloadableType(this.type, DOWNLOADABLE_MESSAGE)
  }

  async download<Type extends DownloadType = 'buffer'>(
    type?: Type,
  ): Promise<DownloadResult<Type>> {
    const t = type ?? 'buffer'
    if (t !== 'buffer' && t !== 'stream') throw new TypeError('Invalid media download mode')
    if (this._yabai.transportInfo) {
      const download = normalizedContent.get(this.webMessage)?.download
      if (!download) throw new TransportUnsupportedError('media download')
      const result = await download(t)
      if (t === 'buffer' && Buffer.isBuffer(result)) return result as DownloadResult<Type>
      if (t === 'stream' && result instanceof Readable) {
        const output = new PassThrough()
        pipeline(result, output, () => { /* pipeline forwards stream errors to the returned stream */ })
        return output as DownloadResult<Type>
      }
      if (result instanceof Readable) result.destroy()
      throw new TypeError('Invalid transport media download result')
    }

    if (t === 'stream') {
      const res = await downloadMediaMessage(
        this.webMessage,
        'stream',
        {},
        {
          reuploadRequest: this._conn.updateMediaMessage,
          logger: this._conn.logger,
        },
      )
      return res as unknown as DownloadResult<Type>
    }

    const res = await downloadMediaMessage(
      this.webMessage,
      'buffer',
      {},
      {
        reuploadRequest: this._conn.updateMediaMessage,
        logger: this._conn.logger,
      },
    )
    return res as unknown as DownloadResult<Type>
  }

  async send(
    content: string | MessageContent,
    options?: YabaiMessageGenerationOpts,
  ): Promise<AnyYabaiMessage> {
    if (typeof content === 'string') {
      content = { text: content, mentions: parseMention(content) }
    } else if ('caption' in content && !('document' in content) && !content.mentions?.length) {
      content = { ...content, mentions: parseMention(content.caption ?? '') }
    } else if ('text' in content && !content.mentions?.length) {
      content = { ...content, mentions: parseMention(content.text ?? '') }
    }

    const waMessage = await traceSpan('send', async () => {
      const sent = await this._conn.sendMessage(
        options?.to || this.webMessage.key.remoteJid!,
        content,
        options as MessageSendOptions,
      )
      if (!sent) throw new Error('Failed to send message')
      return sent
    })
    const deferred = deferredGroups.get(this)
    // A normalized moderation operation may have invalidated the group cache
    // before sending its response. The delivery has already happened; do not
    // require a second metadata request merely to return the sent message.
    if (this._yabai.transportInfo && isJidGroup(waMessage.key.remoteJid!) && !this._yabai.caches.groups.has(waMessage.key.remoteJid!)) {
      return YabaiMessage.createDeferred(this._yabai, waMessage, this._conn, jid => this._yabai.ensureTransportGroup(jid, this._conn))
    }
    return deferred ? YabaiMessage.createDeferred(this._yabai, waMessage, this._conn, deferred.load) : YabaiMessage.create(this._yabai, waMessage, this._conn)
  }

  async react(emoji?: string) {
    if (emoji === undefined) emoji = ''
    return await this.send({ react: { key: this.webMessage.key, text: emoji } })
  }

  async unreact() {
    return await this.react()
  }

  async edit(...content: string[]): Promise<AnyYabaiMessage>
  async edit(
    ...contentAndOptions: [...string[], YabaiMessageGenerationOpts]
  ): Promise<AnyYabaiMessage>
  async edit(...args: (string | YabaiMessageGenerationOpts)[]): Promise<AnyYabaiMessage> {
    if (!this.webMessage.key) {
      throw new Error('Message key is missing')
    }

    let options: YabaiMessageGenerationOpts | undefined
    let contentParts: string[]

    const last = args[args.length - 1]

    if (typeof last === 'object') {
      options = last as YabaiMessageGenerationOpts
      contentParts = args.slice(0, -1) as string[]
    } else {
      contentParts = args as string[]
    }

    const content = contentParts.join('\n')
    return await this.send({ edit: this.webMessage.key, text: content }, options)
  }

  async reply(content: string | MessageContent, options?: YabaiMessageGenerationOpts) {
    options = {
      quoted: this.webMessage,
      ...options,
    }
    return await this.send(content, options)
  }

  async delete() {
    return await this.send({ delete: this.webMessage.key })
  }

  isGroup(): this is YabaiMessage<'group'> {
    return deferredGroups.has(this) ? this.kind === 'group' : isJidGroup(this.chat.id) === true
  }

  isPrivate(): this is YabaiMessage<'private'> {
    return !this.isGroup()
  }

  getMentions(innerMessage: ReturnType<typeof getInnerMessage>): YabaiSender<YabaiMessageKind>[] {
    return this.buildMentions(innerMessage, this.chat)
  }

  private buildMentions(innerMessage: ReturnType<typeof getInnerMessage>, chat: YabaiChat<Kind>): YabaiSender<YabaiMessageKind>[] {
    const mentions = getMentions(innerMessage)
    if (chat.isGroup()) {
      return mentions.map((id) => {
        const participant = (chat as GroupChat).findParticipant(id)
        if (!participant) return this.buildPrivateSender({ id })
        return this.buildGroupSender(
          chat as GroupChat,
          {
            id: participant.id,
            pn: participant.pn,
          },
          participant.pn?.split('@')[0] || participant.id.split('@')[0]!,
        )
      })
    }
    return mentions.map((id) => this.buildPrivateSender({ id }))
  }

  private buildChat(): YabaiChat<Kind> {
    const chat = parseChatId(this.webMessage)
    const idIsGroup = isJidGroup(chat.id) === true
    if (idIsGroup)
      return new GroupChat(
        this._yabai,
        this._conn,
        chat,
        this.webMessage,
      ) as unknown as YabaiChat<Kind>
    return new PrivateChat(chat) as unknown as YabaiChat<Kind>
  }

  private buildPrivateSender(idEntry?: IdEntry): YabaiSender<'private'> {
    if (!idEntry) idEntry = parseSenderId(this.webMessage, this._conn)
    return new PrivateSender(idEntry, this.webMessage) as unknown as YabaiSender<'private'>
  }

  private buildGroupSender(
    groupChat: GroupChat,
    idEntry?: IdEntry,
    pushName?: string,
  ): YabaiSender<'group'> {
    if (!idEntry) idEntry = parseSenderId(this.webMessage, this._conn)
    return new GroupSender(
      this._yabai,
      groupChat,
      idEntry,
      this.webMessage,
      pushName,
    ) as unknown as YabaiSender<'group'>
  }

  private buildSender(
    chat: YabaiChat<Kind>,
    isGroup?: boolean,
    senderId?: IdEntry,
  ): YabaiSender<Kind> {
    if (isGroup || chat.isGroup()) {
      return this.buildGroupSender(chat as GroupChat, senderId)
    }
    return this.buildPrivateSender(senderId) as YabaiSender<Kind>
  }

  /**
   * Same rationale as `serialize()`: build a plain typed object instead of
   * paying for `proto.WebMessageInfo.fromObject(...)`'s reflection-based
   * deep validation. This runs on every message that quotes another
   * message, so it's a hot path.
   */
  private parseQuoted(innerMessage: ReturnType<typeof getInnerMessage>) {
    const normalized = normalizedContent.get(this.webMessage)
    if (normalized) {
      return normalized.quoted ? YabaiMessage.create(this._yabai, normalized.quoted, this._conn) : null
    }
    let quoted: AnyYabaiMessage | null = null
    const contextInfo = getContextInfo(innerMessage)
    if (contextInfo) {
      if (contextInfo.quotedMessage) {
        const q = contextInfo.quotedMessage
        const isQuoteditself = !isLidUser(contextInfo.participant!)
        const participant = isQuoteditself
          ? this.webMessage.key.participant
          : contextInfo.participant

        const webQuotedMessage = {
          key: {
            remoteJid: this.webMessage.key?.remoteJid,
            id: contextInfo.stanzaId,
            participant,
            participantAlt: isQuoteditself ? contextInfo.participant : undefined,
            fromMe: this.isGroup()
              ? areJidsSameUser(contextInfo.participant!, this._conn.user?.id)
              : //@ts-ignore
                areJidsSameUser(this.webMessage.key.remoteJid!, this._conn.user?.id),
          },
          message: q,
        } as MessageEnvelope

        quoted = YabaiMessage.create(this._yabai, webQuotedMessage, this._conn)
      }
    }
    return quoted
  }
}

// Bind only message I/O operations on demand. Keep the cache outside the
// instance so both ordinary and descriptor-based Prism clones get their own
// receivers. Routing, clone(), and context inspection allocate no bound methods.
const messageOperations = ['send', 'reply', 'edit', 'delete', 'react', 'unreact', 'pin', 'unpin', 'resend', 'download'] as const satisfies readonly (keyof YabaiMessage)[]
for (const key of messageOperations) {
  const prototype = YabaiMessage.prototype
  type Operation = (...args: never[]) => unknown
  let method: Operation = Object.getOwnPropertyDescriptor(prototype, key)!.value
  let bindings = new WeakMap<object, Operation>()
  Object.defineProperty(prototype, key, {
    configurable: true,
    enumerable: false,
    get(this: object) {
      // Preserve reflective access and prototype-level instrumentation.
      if (this === prototype) return method
      let bound = bindings.get(this)
      if (!bound) {
        bound = method.bind(this)
        bindings.set(this, bound)
      }
      return bound
    },
    set(this: object, value: Operation) {
      if (this === prototype) {
        method = value
        bindings = new WeakMap()
      } else {
        // Preserve explicit instance overrides, just like writable methods.
        Object.defineProperty(this, key, { value, writable: true, configurable: true, enumerable: true })
      }
    },
  })
}
