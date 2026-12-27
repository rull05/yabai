# @yabaijs/zapo-adapter

Initial Zapo transport for Yabai 2.0.0-alpha.6.2, developed against the Zapo
1.14.0 source. The package accepts a user-configured Zapo store and creates its own `WaClient`
when started. It does not import Baileys or destroy your store.
Only the bootstrap is adapter-specific; the application stays portable.

## Bootstrap

Install the core, this adapter, `zapo-js@1.14.0` and
`@zapo-js/store-sqlite@1.5.0` (or pack these from their source repositories
if the relevant versions are not yet published).

```ts
import { createStore } from 'zapo-js'
import { createSqliteStore } from '@zapo-js/store-sqlite'
import { createTransport } from '@yabaijs/zapo-adapter'
import { createApp } from './app.js'

const store = createStore({
    backends: { sqlite: createSqliteStore({ path: 'zapo-auth.db', driver: 'auto' }) },
    providers: {
        auth: 'sqlite', signal: 'sqlite', preKey: 'sqlite',
        session: 'sqlite', identity: 'sqlite', senderKey: 'sqlite',
        appState: 'sqlite', privacyToken: 'sqlite', messages: 'sqlite',
        threads: 'sqlite', contacts: 'sqlite',
    },
})
const number = process.env.BOT_NUMBER
const transport = createTransport({
    auth: store,
    sessionId: 'yabai',
    ...(number ? { pairing: { number, onCode: code => console.log('Pairing code:', code) } }
        : { onQr: qr => console.log('QR payload:', qr) }),
    onError: error => console.error('Yabai ingress failed:', error),
})
const app = createApp(transport)
await app.run()
process.once('SIGINT', () => { void app.stop().catch(console.error) })
```

The adapter and native client are silent by default. Pass `logger: new ConsoleLogger('info')` (imported from `zapo-js`) to `createTransport` to enable native logging. `onError`, `onQr` and `pairing.onCode` are explicit output hooks. Core logging is enabled separately with `app.useLogger()`; Zapo's message-first logger is not the same interface as Yabai's core logger.

Keep credentials, QR payloads and pairing codes private. If using QR mode,
render the payload with your own QR renderer via `onQr`; this adapter does not
include a terminal QR renderer. Do not use the same store/session concurrently
in multiple clients, including outside the adapter. Use a separate auth store
from Baileys and pair this device independently. The optional `sessionId`
defaults to `yabai`; keep it stable across restarts. `app.stop()` disconnects the
native client without destroying the store; callers may destroy the store after
final shutdown if they no longer need it.

## Scope

- Automatic own-account identity after `connection: open` and successful native
  `connect()`. Pairing requests a code on the initial `auth_qr` or
  `auth_pairing_required` event, ignores QR rotations after issuing a code, and
  honors native pairing refresh requests without overlapping requests.
- Private and group text, incoming/outgoing sender aliases when present in
  credentials, the native message key or native group sender attributes, mentions, and display name.
  Sender-key distribution sidecars and decoder metadata are excluded from
  content classification; control-only and protected payloads remain unsupported.
- Text commands and replies work in disappearing-message chats, including text in nested ephemeral and group-mentioned envelopes. Expired inbound originals cannot be used for cached replies. The SDK manages the outgoing chat timer.
- Ordinary image, video, audio, sticker and document attachments are available on demand as a buffer or stream, including same-chat quotes. Receiving an attachment does not download it.
- Send media from a buffer, readable stream, local file or HTTP(S) URL. Zapo handles upload and delivery.
- Incoming image, video and document captions route as message text with media metadata. Text replies quote the observed native media without downloading it.
- Text send and reply to observed text originals. A bounded chat-scoped cache
  supplies the native quote reference. An embedded text quote is readable after
  a cache miss but is not a verified original or a send/mutation target.
- Inbound button/list responses use the same selection ID and kind as Baileys;
  ordinary group-mentioned and forwarded envelopes are normalized before classification.
  Device-sent envelopes are accepted only for self-authored messages with matching destination.
- Inbound reactions, group metadata, and membership/cache invalidation.
- Bounded startup queue and timeout, stop/start, terminal close handling and
  stale-operation rejection. No automatic reconnect in alpha.6: on a terminal
  close, explicitly stop and restart the application with its saved store.
- `sender.id` is always available; `jid`, `lid`, and `pn` are available when
  native identifiers allow it. No active PN/LID lookup or invented mapping.
- Outbound edit (own text only), revoke, reaction (including removal), pin and unpin.
  Mutation targets must be observed, or acknowledged outgoing sends, with matching chat,
  ownership and group participant. Sent media is targetable before its native echo,
  but cannot be quoted or downloaded until its native payload is observed.
- Forward observed ordinary text and media through the native SDK, using a new
  destination message ID, preserving captions, mentions and forwarding count.
  Source quote/expiration context is not copied. Known expiring originals,
  protected messages, embedded-only quotes, selections and compound stickers are
  not forwardable. Outgoing media requires a native echo before forwarding again.
  Outgoing text acknowledgements do not expose the destination's native timer;
  the SDK applies the destination's disappearing-message policy on send.
- Group add, remove, promote and demote via native participant APIs. Every
  requested participant must have a distinct successful result; partial server
  success is reported as failure, not rolled back. PN/LID aliases must be present
  in the native response to match across address types.
- Group announcement and metadata-edit restriction settings, and invite-code
  lookup. The existing core bridge invalidates group metadata after mutations,
  including partial failures. WhatsApp enforces the bot's group permissions.
- Outbound single-choice buttons and lists via the native protobuf send API.
  The adapter limits buttons to three choices and lists to ten; list action
  text defaults to `Choose`. Mentions and observed quote targets use the same
  native delivery options as text. Acknowledged menus are mutation targets,
  but cannot be edited as text, quoted or forwarded from the adapter cache.
  Native server acceptance does not guarantee recipient UI rendering: legacy
  buttons/lists need live testing on the intended WhatsApp clients. Baileys
  does not yet advertise this capability in this workspace.
- Native-flow responses, view-once content, and full native reconnection
  handling are not implemented in this milestone.

`inspectTransport` advertises `text`, `mediaSend`, `mediaDownload`, `interactiveSend`, `messageMutation`, `forward`, `groupMetadata`, `groupParticipants`, `groupSettings` and `groupInvite`. Inbound reactions
and text quotes are features of normalized ingress rather than outbound capability
flags. The adapter compiles against the official
`zapo-js@1.14.0` client, events, logger and store types and loads the SDK on
startup. Install the SDK to build or use this adapter; core does not require it.

## Verification

From the workspace root:

```sh
npm run test:adapter-zapo
npm run test:adapter-sdk
```

Both commands check compatibility with the installed SDK declarations. Live test
with `!ping` from another account, reply to a text, and inspect sender identity.
Verify owner guards using the full JID or bare PN and check a group command.

### Diagnosing group commands

Enable `logger: new ConsoleLogger('debug')` in `createTransport` and a
separate Pino logger with `app.useLogger(pino({ level: 'debug' }))`. The adapter
emits `Zapo adapter ingress` debug events with a reason and group flag; unsupported content also reports the envelope and protobuf field names, without
logging raw messages, identifiers or authentication data in those events. The
native SDK and application loggers can include sensitive information; keep debug
logs private. A `text accepted for dispatch` event means the adapter passed text
to Yabai, not that a command matched or its guard passed. A missing sender alias
can still prevent group participant resolution or an owner guard from succeeding;
no phone number is inferred from a LID.
