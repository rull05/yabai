import { IdEntry, YabaiChat } from '../types/index.js'
import type { GroupChat } from './group-chat.js'

export class PrivateChat implements YabaiChat<'private'> {
  id: string
  pn?: string

  constructor({ id, pn }: IdEntry) {
    this.id = id
    this.pn = pn
  }

  isGroup(): this is GroupChat {
    return false
  }

  isLocked(): boolean {
    return false
  }
}