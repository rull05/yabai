# Sender identity (v2.0.0-alpha.3.1)

Every command sender, quoted sender, mention, group participant and `chat.bot`
exposes a guaranteed primary address and these aliases when known:

| Field | Example | Meaning |
| --- | --- | --- |
| `id` | `12345@lid` or `628123@s.whatsapp.net` | Primary address: LID if known, otherwise full phone-number JID |
| `jid` | `628123@s.whatsapp.net` | Full phone-number JID |
| `lid` | `12345@lid` | Full linked ID |
| `pn` | `628123` | Phone number as a string, without the JID suffix |

Unavailable aliases are `undefined`. In particular, a LID-only sender does not
have a `jid` or `pn`. No phone number is inferred from the digits of a LID.
Device suffixes are normalized away. Conflicting aliases are rejected during
participant hydration. `id` is always a valid normalized LID or phone-number
JID; hydration rejects identities without either address. It can change if
a verified LID becomes available later, so it is not a permanent database key.

Use `sender.jid` for a full-JID owner check, or `sender.pn` for a digits-only
owner check. Validate the configured owner before installing the guard:

```ts
const owner = process.env.OWNER_JID
if (!owner || !/^\d+@s\.whatsapp\.net$/.test(owner)) {
    throw new Error('OWNER_JID must be a full phone-number JID')
}
app.extend(seed => seed.guard(({ sender }) => sender.jid === owner))
```

When an operation accepts either address, use `sender.id` directly. For
owner checks, compare verified aliases rather than assuming that the primary
address is always a phone-number JID. `chat.id`, `key.id` and the public
adapter contract (`TransportIdentity.id` and `.phone`) are unchanged.
