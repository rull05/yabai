import type { GroupParticipantData } from '../transport/types.js'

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
  pn?: string
  role: R

  protected _yabai: Yabai<any, any>

  constructor(yabai: Yabai<any, any>, participant: GroupParticipantData | AnyYabaiGroupParticipant) {
    const isYabaiGroupParticipant = (p: unknown): p is AnyYabaiGroupParticipant => {
      return p instanceof GroupParticipant
    }

    if (isYabaiGroupParticipant(participant)) {
      this.id = participant.id
      this.pn = participant.pn
      this.role = participant.role as R
    } else {
      this.id = participant.lid || participant.id
      this.pn = participant.phoneNumber ?? undefined
      this.role = (participant.admin ?? 'member') as R
    }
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