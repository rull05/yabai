import type { MessageEnvelope } from '../transport/types.js'
import { jidDecode } from '../transport/protocol.js'

import { IdEntry, YabaiSender } from '../types/index.js'
import type { GroupSender } from './group-sender.js'

export class PrivateSender implements YabaiSender<'private'> {
  id: string
  pn?: string
  pushName?: string
  user: string

  constructor({ id, pn }: IdEntry, message: MessageEnvelope) {
    this.id = id
    this.pn = pn
    const jid = jidDecode(pn || id)
    this.user = jid?.user!
    this.pushName = message.pushName ?? this.user
  }

  isAdmin(): boolean {
    return false
  }

  isSuperAdmin(): boolean {
    return false
  }

  inGroup(): this is GroupSender<any> {
    return false
  }
}