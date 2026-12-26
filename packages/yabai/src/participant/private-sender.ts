import type { MessageEnvelope } from '../transport/types.js'
import { senderIdentity } from './identity.js'

import { IdEntry, YabaiSender } from '../types/index.js'
import type { GroupSender } from './group-sender.js'

export class PrivateSender implements YabaiSender<'private'> {
  id: string
  jid?: string
  lid?: string
  pn?: string
  pushName?: string
  user: string

  constructor({ id, pn }: IdEntry, message: MessageEnvelope) {
    const identity = senderIdentity(id, pn)
    this.id = identity.id
    Object.assign(this, identity)
    this.user = this.pn ?? this.lid?.split('@')[0] ?? ''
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