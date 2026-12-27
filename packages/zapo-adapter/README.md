# @yabaijs/zapo-adapter

Initial Zapo transport for Yabai 2.0.0-alpha.6.1, developed against the Zapo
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
  credentials or the native message key, mentions, and display name.
- Text send and reply to observed text originals. A bounded chat-scoped cache
  supplies the native quote reference. An embedded text quote is readable after
  a cache miss but is not a verified original or a send/mutation target.
- Inbound reactions, group metadata, and membership/cache invalidation.
- Bounded startup queue and timeout, stop/start, terminal close handling and
  stale-operation rejection. No automatic reconnect in alpha.6: on a terminal
  close, explicitly stop and restart the application with its saved store.
- `sender.id` is always available; `jid`, `lid`, and `pn` are available when
  native identifiers allow it. No active PN/LID lookup or invented mapping.
- Media send/download, media quotes, mutation, forwarding, interactive messages,
  group administration, disappearing/view-once content, and full native
  reconnection handling are not implemented in this milestone.

`inspectTransport` advertises only `text` and `groupMetadata`. Inbound reactions
and text quotes are features of normalized ingress rather than outbound capability
flags. Native client and store integration use structural interfaces checked by the
opt-in native type test. The adapter lazily imports Zapo during startup; builds
and fixture tests do not need the native SDK.
The optional peer declares the tested SDK version; a real connection needs a
separate SDK installation. No native SDK dependency is introduced into core.

## Verification

From the workspace root:

```sh
npm run test:adapter-zapo
npm run test:adapter-sdk
```

With `zapo-js@1.14.0` installed in the development workspace, additionally run
`npm run test:adapter-zapo-native-types` after building the adapter. Live test
with `!ping` from another account, reply to a text, and inspect sender identity.
Verify owner guards using the full JID or bare PN and check a group command.
