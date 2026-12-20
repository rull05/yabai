import assert from 'node:assert'
import { format } from 'node:util'

import { jidDecode, WAMessage } from 'baileys'

import type { Yabai } from '../index.js'

import type { GroupChat } from '../chat/group-chat.js'
import { IdEntry, YabaiGroupParticipantRole, YabaiSender } from '../types/index.js'
import { GroupParticipant } from './group-participant.js'

export class GroupSender<R extends YabaiGroupParticipantRole>
  extends GroupParticipant<R>
  implements YabaiSender<'group'>
{
  pn?: string
  user: string
  pushName?: string

  constructor(
    yabai: Yabai<any, any>,
    chat: GroupChat,
    { id, pn }: IdEntry,
    message: WAMessage,
    pushName?: string,
  ) {
  
    const participant = chat.findParticipant(id) ?? (pn ? chat.findParticipant(pn) : undefined)
    assert(
      participant,
      `Participant not found: ${format({ id, pn })} on ${format(chat.participants())}`,
    )
    super(yabai, participant)
    this.id = id
    this.pn = pn || participant.pn
    const jid = jidDecode(this.pn || this.id)
    this.user = jid!.user
    this.pushName = pushName ? pushName : message.pushName!
  }

  inGroup(): this is GroupSender<any> {
    return true
  }
}