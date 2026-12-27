# @yabaijs/baileys-adapter

The normalized Baileys adapter for Yabai. It is available as a local tarball; this package is not published to npm.

```ts
import { Yabai } from 'yabai'
import { createTransport } from '@yabaijs/baileys-adapter'
import { useMultiFileAuthState } from 'baileys'

const auth = await useMultiFileAuthState('auth_info')
const transport = createTransport({
    auth,
    onQr: qr => { /* render QR privately */ },
})
const app = new Yabai({ transport }).usePrefix('!')
    .command('ping', c => c.action('pong'))
await app.run()
```

The public factory is `createTransport(options)` with the exported `TransportOptions` type. Its options are Baileys-specific; all native adapter packages should follow this naming convention.

The adapter discovers the authenticated account identity before accepting events and rejects account changes during reconnect. Pairing is configured in adapter options (`pairing: { number, onCode }`); the caller chooses the authentication state. The adapter and its native socket default to a silent logger; pass `logger: pino({ level: 'info' })` explicitly to enable logging. QR and pairing codes are delivered only through `onQr` / `pairing.onCode`, never printed automatically. Use an explicit callback for a fresh session. Core logging is independent and can be enabled with `app.useLogger(logger)`. Call `await app.stop()` during shutdown.

From the repository root, build Yabai, install adapter dependencies (`npm ci`), then run `npm run build:adapter-baileys`. Pack core and adapter separately and install their tarballs together. The adapter is not published by this patch. Optional native auth stores are available from `./auth/mongodb` and `./auth/postgres`.

## Identity and quote handling

Group participant aliases are enriched with the same bounded, socket-local
mapping resolver used for incoming senders. Missing mappings are left unknown;
large groups may exceed the concurrent lookup budget and receive partial
alias coverage. The original native message keys are retained.

Incoming ordinary text/media can expose a one-level quoted snapshot. A cached
observed original takes precedence; on a cache miss, the adapter falls back to
`contextInfo.quotedMessage` when the same-chat reference and claimed sender are
valid. Embedded content and authorship are unverified: do not use quoted sender
identity or quoted text as authorization evidence. Cross-chat, self-referential,
malformed and conflicting cached participant claims are rejected. Known unsupported
originals, protected wrappers and view-once media are not recovered.

Ordinary embedded media with valid WhatsApp download locations gets a separate,
bounded, socket-local download reference. No native reupload is attempted on a
synthetic key; expired media may fail. Fallback snapshots do not populate the
observed-message cache, so forwarding, mutation and replying directly to an
unobserved original remain unsupported. Replying to the incoming message works
normally. Both caches are cleared on disconnect; a new incoming quote can use
its embedded payload again after reconnect.
Media captions preserve mentions, and incoming messages preserve push names.
Cache entries and in-flight native results cannot survive a reconnect.
