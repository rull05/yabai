import type { GroupMetadata } from '../transport/types.js'

import type { Yabai } from '../yabai/yabai.js'
import { AnyYabaiGroupParticipant } from '../types/index.js'
import { GroupParticipant } from '../participant/group-participant.js'

export type ParticipantIndex = {
  list: AnyYabaiGroupParticipant[]
  byId: Map<string, AnyYabaiGroupParticipant>
}


const caches = new WeakMap<Yabai<any, any>, WeakMap<GroupMetadata, ParticipantIndex>>()

export const getParticipantIndex = (
  yabai: Yabai<any, any>,
  metadata: GroupMetadata,
): ParticipantIndex => {
  let cache = caches.get(yabai)
  if (!cache) { cache = new WeakMap(); caches.set(yabai, cache) }
  const cached = cache.get(metadata)
  if (cached) return cached

  const byId = new Map<string, AnyYabaiGroupParticipant>()
  const list = metadata.participants.map((p) => {
    const participant = new GroupParticipant(yabai, p)
    for (const address of [participant.lid, participant.jid]) {
      if (!address) continue
      if (byId.has(address)) throw new Error('Duplicate transport participant identity')
      byId.set(address, participant)
    }
    return participant
  })

  const index: ParticipantIndex = { list, byId }
  cache.set(metadata, index)
  return index
}