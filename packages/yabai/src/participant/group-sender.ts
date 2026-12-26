import assert from 'node:assert'
import { format } from 'node:util'

import type { MessageEnvelope } from '../transport/types.js'
import { senderIdentity } from './identity.js'

import type { Yabai } from '../yabai/yabai.js'

import type { GroupChat } from '../chat/group-chat.js'
import { IdEntry, YabaiGroupParticipantRole, YabaiSender } from '../types/index.js'
import { GroupParticipant } from './group-participant.js'

export class GroupSender<R extends YabaiGroupParticipantRole>
  extends GroupParticipant<R>
  implements YabaiSender<'group'>
{
  user: string
  pushName?: string

  constructor(
    yabai: Yabai<any, any>,
    chat: GroupChat,
    { id, pn }: IdEntry,
    message: MessageEnvelope,
    pushName?: string,
  ) {
  
    const aliases = senderIdentity(id, pn)
    const byLid = aliases.lid ? chat.findParticipant(aliases.lid) : undefined
    const byJid = aliases.jid ? chat.findParticipant(aliases.jid) : undefined
    if (byLid && byJid && byLid !== byJid) {
      throw new Error('Conflicting transport participant identities')
    }
    const participant = byLid ?? byJid
    assert(participant, `Participant not found: ${format({ id, pn })}`)
    // Verify both namespaces before accepting any role from group metadata.
    const merged = senderIdentity(aliases.lid, aliases.jid, participant.lid, participant.jid)
    super(yabai, participant)
    Object.assign(this, merged)
    this.user = this.pn ?? this.lid?.split('@')[0] ?? ''
    this.pushName = pushName ? pushName : message.pushName ?? undefined
  }

  inGroup(): this is GroupSender<any> {
    return true
  }
}