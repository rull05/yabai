import assert from 'node:assert'
import { format } from 'node:util'

import type { MessageEnvelope } from '../transport/types.js'
import { jidDecode } from '../transport/protocol.js'

import type { Yabai } from '../yabai/yabai.js'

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
    message: MessageEnvelope,
    pushName?: string,
  ) {
  
    const primary = chat.findParticipant(id)
    const alternate = pn && (!primary || yabai.transportInfo) ? chat.findParticipant(pn) : undefined
    const participant = primary ?? alternate
    if (yabai.transportInfo && participant) {
      if ((primary && alternate && primary !== alternate) ||
          (id.endsWith('@lid') && participant.id.endsWith('@lid') && id !== participant.id) ||
          (pn && pn !== id && participant.pn && pn !== participant.pn)) {
        throw new Error('Conflicting transport participant identities')
      }
    }
    assert(
      participant,
      `Participant not found: ${format({ id, pn })} on ${format(chat.participants())}`,
    )
    super(yabai, participant)
    this.id = id
    this.pn = pn || participant.pn
    const jid = jidDecode(this.pn || this.id)
    this.user = jid!.user
    this.pushName = pushName ? pushName : message.pushName ?? undefined
  }

  inGroup(): this is GroupSender<any> {
    return true
  }
}