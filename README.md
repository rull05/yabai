# YabaiJS

A type-safe WhatsApp application framework with declarative commands, plugins,
Prism context inference, compiled execution, conversations and interchangeable
WhatsApp adapters.

**2.0.0-alpha.6.1 — Initial Zapo adapter (development prerelease).** No native SDK is
required by `yabai`. Use `new Yabai()` for plugins and `new Yabai({ transport })`
for runnable applications. See [plugin composition](docs/PLUGINS.md) and
[alpha.1 migration and verification](docs/V2-ALPHA-1.md) for the core independence changes.
Older v1 guides may still describe the previous runtime.

## Application

```ts
import { Yabai, type TransportAdapter } from 'yabai'

const ping = new Yabai()
    .command('ping', c => c.action('Pong!'))

export function createApp(transport: TransportAdapter) {
    return new Yabai({ transport })
        .usePrefix('!')
        .use(ping)
        .compile().prism()
}
```

## Adapters

The application does not import native SDKs. The bootstrap creates one adapter.

```ts
import { createTransport } from '@yabaijs/baileys-adapter'
import { useMultiFileAuthState } from 'baileys'
import { createApp } from './app.js'

const transport = createTransport({
    auth: await useMultiFileAuthState('auth_info'),
})
const app = createApp(transport)
await app.run()
```

The adapter discovers the account identity automatically after authentication.
Use `pairing` in adapter options for pairing-code authentication. Credentials
and native connection configuration stay outside the framework.

| Package | State in alpha.6 |
| --- | --- |
| `yabai` | Independent core candidate |
| `@yabaijs/baileys-adapter` | Extracted normalized implementation; local package |
| `@yabaijs/memory-adapter` | Offline testing adapter; local package |
| `@yabaijs/adapter-testkit` | Shared transport conformance suite |
| `create-yabai` | Project initializer |
| `@yabaijs/zapo-adapter` | Initial text and group metadata implementation; local package |

For Zapo, supply your configured authentication store to the same factory name:

```ts
import { createTransport } from '@yabaijs/zapo-adapter'

const transport = createTransport({ auth: store, sessionId: 'yabai' })
await createApp(transport).run()
```

Here `store` is the native Zapo store configured by the bootstrap. The adapter creates and connects its own WaClient. See the
[Zapo adapter guide](packages/zapo-adapter/README.md) for a complete SQLite
example, capability coverage, pairing and live verification. Zapo is an optional
peer of that adapter; its actual SDK must be installed by the application.

No npm publication is performed by this change.

## Development

Use Node.js 24 or newer. The repository root is a private npm workspace, not the
published `yabai` package. A single lockfile manages all workspace dependencies.

Core-only development (no native WhatsApp SDK installed):

```sh
npm ci --workspace=yabai --workspace=@yabaijs/memory-adapter --workspace=@yabaijs/adapter-testkit --include-workspace-root
npm test
npm run test:core
npm run test:declarations
npm run test:transport-package
```

Full development (includes Baileys):

```sh
npm ci
npm run build:all
npm run test:adapter-sdk
npm run test:scaffold
```

To pack local releases, build first, then pack individual workspaces:

```sh
npm run build:all
npm pack --workspace=yabai --ignore-scripts --pack-destination ..
npm pack --workspace=@yabaijs/baileys-adapter --ignore-scripts --pack-destination ..
npm pack --workspace=@yabaijs/zapo-adapter --ignore-scripts --pack-destination ..
```

Install both tarballs into a separate application. The core tarball never requires
Baileys; the Baileys adapter declares it as a peer dependency. Clean consumer
smoke tests require network access or a populated npm cache.

See [workspace guide](docs/V2-ALPHA-3.md), [transport contract](packages/yabai/src/transport/contract.ts)
and [Baileys adapter](packages/baileys-adapter/README.md).

License: MIT.

See [Transport SDK](docs/TRANSPORT-SDK.md) for the adapter lifecycle and capability contract.

## Logging and conversation database

Yabai, Baileys and Zapo are silent by default. To enable diagnostics, explicitly
pass a native `logger` to the adapter's `createTransport` and/or use
`app.useLogger(logger)` for framework and command registration logs. Native
loggers are adapter-specific; the core accepts its own Pino-compatible logger.
QR and pairing codes require explicit `onQr` or `pairing.onCode` callbacks.
Errors still reject operations and connection state events still fire.

Durable conversations are opt-in and the path is chosen by the user:

```ts
import { SqliteConversationStore } from 'yabai'

const store = await SqliteConversationStore.open({
    path: './data/my-conversations.sqlite',
    createDirectory: true,
})
app.useConversationStore(store, 'my-bot')
await app.run()
// After await app.stop(), call store.close() on final shutdown.
```

Without an explicitly configured store, conversations use memory.
