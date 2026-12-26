import type { GroupParticipantData } from '../transport/types.js'
import { senderIdentity } from './identity.js'

import type { Yabai } from '../yabai/yabai.js'
import {
  AnyYabaiGroupParticipant,
  YabaiGroupParticipant,
  YabaiGroupParticipantRole,
} from '../types/index.js'

export class GroupParticipant<R extends YabaiGroupParticipantRole>
  implements YabaiGroupParticipant<R>
{
  id: string
  jid?: string
  lid?: string
  pn?: string
  role: R

  protected _yabai: Yabai<any, any>

  constructor(yabai: Yabai<any, any>, participant: GroupParticipantData | AnyYabaiGroupParticipant) {
    const isYabaiGroupParticipant = (p: unknown): p is AnyYabaiGroupParticipant => {
      return p instanceof GroupParticipant
    }

    const isHydrated = isYabaiGroupParticipant(participant)
    const identity = isHydrated
      ? senderIdentity(participant.id, participant.jid, participant.lid)
      : senderIdentity(participant.id, participant.lid, participant.phoneNumber)
    this.id = identity.id
    Object.assign(this, identity)
    this.role = (isHydrated ? participant.role : participant.admin ?? 'member') as R
    this._yabai = yabai
  }

  isAdmin(): boolean {
    return this.role === 'admin' || this.isSuperAdmin()
  }

  isSuperAdmin(): boolean {
    return this.role === 'superadmin'
  }

  isMember(): boolean {
    return this.role === 'member'
  }
}