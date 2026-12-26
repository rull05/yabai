import { jidNormalizedUser } from '../transport/protocol.js'
import type { SenderIdentity } from '../types/index.js'

/** Classify verified aliases by namespace, never infer a PN from a LID. */
export function senderIdentity(...addresses: (string | null | undefined)[]): SenderIdentity {
  let jid: string | undefined
  let lid: string | undefined
  for (const address of addresses) {
    const normalized = jidNormalizedUser(address)
    if (/^\d+@s\.whatsapp\.net$/.test(normalized)) {
      if (jid && jid !== normalized) throw new Error('Conflicting transport participant identities')
      jid = normalized
    } else if (/^\d+@lid$/.test(normalized)) {
      if (lid && lid !== normalized) throw new Error('Conflicting transport participant identities')
      lid = normalized
    }
  }
  const id = lid ?? jid
  if (!id) throw new Error('Missing valid transport participant identity')
  return { id, jid, lid, pn: jid?.slice(0, -'@s.whatsapp.net'.length) }
}
