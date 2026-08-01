import { Transform } from 'node:stream'

import {
  AnyMessageContent,
  areJidsSameUser,
  downloadMediaMessage,
  generateMessageIDV2,
  getContentType,
  isJidGroup,
  isLidUser,
  MessageRelayOptions,
  MiscMessageGenerationOptions,
  normalizeMessageContent,
  proto,
  WAMessage,
  WASocket,
} from 'baileys'

import { DOWNLOADABLE_MESSAGE, Yabai } from '../index.js'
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
import { getInnerMessage, getMentions, parseChatId, parseSenderId } from './utils.js'

type DownloadType = 'buffer' | 'stream'
type DownloadResult<T extends DownloadType> = T extends 'buffer' ? Buffer : Transform

export class YabaiMessage<const Kind extends YabaiMessageKind = 'private'> {
  public readonly kind: YabaiMessageKind

  webMessage: WAMessage
  message: proto.IMessage
  chat: YabaiChat<Kind>
  sender: YabaiSender<Kind>
  key: WAMessage['key']

  quoted: AnyYabaiMessage | null
  msg: ReturnType<typeof getInnerMessage>
  mimetype: string
  type: MessageObjectKeys | 'conversation'
  mentions: YabaiSender<Kind>[]
  isViewonce: boolean
  text: string

  protected _conn: WASocket
  protected _yabai: Yabai

  private constructor(yabai: Yabai, webMessage: WAMessage, conn: WASocket) {
    this.webMessage = webMessage
    this._conn = conn
    this._yabai = yabai

    this.chat = this.buildChat()
    this.sender = this.buildSender(this.chat, this.chat.isGroup())

    this.kind = isJidGroup(this.chat.id) ? 'group' : 'private'

    const message = normalizeMessageContent(webMessage.message)
    const type = getContentType(message) as keyof WAMessage
    const innerMessage = getInnerMessage(message!, type as MessageObjectKeys)

    this.message = message!
    this.type = (type || '') as MessageObjectKeys
    this.quoted = this.parseQuoted(innerMessage)
    this.msg = innerMessage
    this.mimetype = getMimetype(this.message)
    this.mentions = this.getMentions(innerMessage)
    this.isViewonce = isViewonce(this.type, this.message)
    this.text = getMessageText(this.message)
    this.key = webMessage.key
  }

  clone(overrides?: Partial<YabaiMessage>): YabaiMessage<Kind> {
    const cloned = Object.create(Object.getPrototypeOf(this))
    Object.assign(cloned, this, overrides)
    return cloned
  }
  

  static create(
    yabai: Yabai,
    message: WAMessage,
    conn: WASocket,
  ): YabaiMessage<'group'> | YabaiMessage<'private'> {
    return new YabaiMessage(yabai, message, conn) as AnyYabaiMessage
  }


  serialize(): WAMessage {
    const key: WAMessage['key'] = {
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
    } as WAMessage
  }

  setText(message: proto.IMessage, text: string) {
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
    await this._conn.relayMessage(to, serialized.message!, options)
    return serialized
  }

  async pin(time: 86400 | 604800 | 2592000) {
    return await this.send({
      pin: this.webMessage.key,
      type: proto.PinInChat.Type.PIN_FOR_ALL,
      time,
    })
  }

  async unpin() {
    return await this.send({
      pin: this.webMessage.key,
      type: proto.PinInChat.Type.UNPIN_FOR_ALL,
    })
  }

  isDownloadable(): boolean {
    return isDownloadableType(this.type, DOWNLOADABLE_MESSAGE)
  }

  async download<Type extends DownloadType = 'buffer'>(
    type?: Type,
  ): Promise<DownloadResult<Type>> {
    const t = (type ?? 'buffer') as DownloadType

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
    content: string | AnyMessageContent,
    options?: YabaiMessageGenerationOpts,
  ): Promise<AnyYabaiMessage> {
    if (typeof content === 'string') {
      content = { text: content }
    }
    if ('caption' in content && !('document' in content) && !content.mentions?.length) {
      content.mentions = parseMention(content.caption)
    } else if ('text' in content && !content.mentions?.length) {
      content.mentions = parseMention(content.text)
    }

    const waMessage = await this._conn.sendMessage(
      options?.to || this.webMessage.key.remoteJid!,
      content,
      options as MiscMessageGenerationOptions,
    )
    if (!waMessage) throw new Error('Failed to send message')
    return YabaiMessage.create(this._yabai, waMessage, this._conn)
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

  async reply(content: string | AnyMessageContent, options?: YabaiMessageGenerationOpts) {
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
    return isJidGroup(this.chat.id) === true
  }

  isPrivate(): this is YabaiMessage<'private'> {
    return !this.isGroup()
  }

  getMentions(innerMessage: ReturnType<typeof getInnerMessage>): YabaiSender<Kind>[] {
    const mentions = getMentions(innerMessage)
    if (this.isGroup()) {
      return mentions.map((id) => {
        const participant = this.chat.findParticipant(id)
        if (!participant) return this.buildPrivateSender({ id })
        return this.buildGroupSender(
          this.chat as GroupChat,
          {
            id: participant.id,
            pn: participant.pn,
          },
          participant.pn?.split('@')[0] || participant.id.split('@')[0]!,
        )
      }) as YabaiSender<Kind>[]
    }
    // @ts-ignore
    return mentions.map((id) => this.buildPrivateSender({ id })) as YabaiSender<Kind>[]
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
    let quoted: AnyYabaiMessage | null = null
    // @ts-ignore trust me bro
    if (innerMessage && innerMessage.contextInfo) {
      // @ts-ignore trust me bro (2)
      const contextInfo = innerMessage.contextInfo as proto.ContextInfo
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
        } as WAMessage

        quoted = YabaiMessage.create(this._yabai, webQuotedMessage, this._conn)
      }
    }
    return quoted
  }
}