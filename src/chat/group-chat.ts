import type { TransportParticipantAction } from '../transport/contract.js'
import assert from 'node:assert'

import type { GroupMetadata, MessageEnvelope, RuntimeConnection } from '../transport/types.js'
import { isJidGroup, jidNormalizedUser } from '../transport/protocol.js'

import type { Yabai } from '../yabai/yabai.js'
import {
  AnyYabaiGroupParticipant,
  IdEntry,
  MaybeArray,
  YabaiChat,
  YabaiGroupParticipant,
  YabaiSender,
} from '../types/index.js'
import { GroupSender } from '../participant/group-sender.js'
import { getParticipantIndex } from './participant-cache.js'

export class GroupChat implements YabaiChat<'group'> {
  id: string
  owner: string | undefined
  pn?: string

  subject!: string
  announce?: boolean | undefined

  bot: YabaiSender<'group'>

  protected _conn: RuntimeConnection
  protected _yabai: Yabai<any, any>
  #groupMetadata: GroupMetadata

  constructor(yabai: Yabai<any, any>, conn: RuntimeConnection, { id, pn }: IdEntry, message: MessageEnvelope) {
    this._yabai = yabai
    this._conn = conn
    this.id = id
    this.pn = pn

    const groupMetadata = yabai.caches.groups.get(this.id)
    assert(groupMetadata, 'Group metadata not found this should not be happen')

    const { participants: _participants, ...metadata } = groupMetadata
    this.#groupMetadata = groupMetadata
    Object.assign(this, metadata)

    const botId = jidNormalizedUser(conn.user?.lid)
    const bot = botId ? this.#index.byId.get(botId) : undefined
    assert(bot, 'Bot not found in group participants this should not be happen')
    this.bot = new GroupSender(yabai, this, { id: bot.id, pn: yabai.transportInfo ? bot.pn : bot.id }, message)
  }

  
  get #index() {
    return getParticipantIndex(this._yabai, this.#groupMetadata)
  }

  isGroup(): this is GroupChat {
    return isJidGroup(this.id) === true
  }

  isLocked(): boolean {
    return this.announce === true
  }

  isUnlocked(): boolean {
    return !this.isLocked()
  }

  findParticipant(id: string): AnyYabaiGroupParticipant | undefined {
    return this.#index.byId.get(id)
  }

  async unlock(): Promise<boolean> {
    if (this.isUnlocked()) return false
    await this.settingUpdate('not_announcement')
    return true
  }

  async lock(): Promise<boolean> {
    if (this.isLocked()) return false
    await this.settingUpdate('announcement')
    return true
  }

  async getInviteLink(): Promise<string | undefined> {
    const code = await this.getInviteCode()
    if (!code) return undefined
    return 'https://chat.whatsapp.com/' + code
  }

  async getInviteCode(): Promise<string | undefined> {
    return await this._conn.groupInviteCode(this.id)
  }

  async promote(participants: MaybeArray<string>): Promise<boolean> {
    const list = Array.isArray(participants) ? participants : [participants]
    return this.#tryAction('promote', () => this.participantsUpdate(list, 'promote'))
  }

  async demote(participants: MaybeArray<string>): Promise<boolean> {
    const list = Array.isArray(participants) ? participants : [participants]
    return this.#tryAction('demote', () => this.participantsUpdate(list, 'demote'))
  }

  async add(participants: MaybeArray<string>): Promise<boolean> {
    const list = Array.isArray(participants) ? participants : [participants]
    return this.#tryAction('add', () => this.participantsUpdate(list, 'add'))
  }

  async kick(participants: MaybeArray<string>): Promise<boolean> {
    const list = Array.isArray(participants) ? participants : [participants]
    return this.#tryAction('kick', () => this.participantsUpdate(list, 'remove'))
  }

  participants(): AnyYabaiGroupParticipant[] {
    return this.#index.list
  }

  members(): YabaiGroupParticipant<'member'>[] {
    return this.participants().filter((p) => !p.isAdmin()) as YabaiGroupParticipant<'member'>[]
  }

  admins(): YabaiGroupParticipant<'admin'>[] {
    return this.participants().filter((p) => p.isAdmin()) as YabaiGroupParticipant<'admin'>[]
  }

  superAdmin(): YabaiGroupParticipant<'superadmin'> {
    return this.participants().find((p) =>
      p.isSuperAdmin(),
    ) as YabaiGroupParticipant<'superadmin'>
  }

  async participantsUpdate(
    participants: string[],
    action: TransportParticipantAction,
  ): ReturnType<RuntimeConnection['groupParticipantsUpdate']> {
    return await this._conn.groupParticipantsUpdate(this.id, participants, action)
  }

  async settingUpdate(
    setting: 'announcement' | 'not_announcement' | 'locked' | 'unlocked',
  ): Promise<void> {
    await this._conn.groupSettingUpdate(this.id, setting)
  }

  async #tryAction(action: string, fn: () => Promise<unknown>): Promise<boolean> {
    try {
      await fn()
      return true
    } catch (error) {
      this._conn.logger?.warn({ err: error, chat: this.id, action }, 'group action failed')
      return false
    }
  }
}