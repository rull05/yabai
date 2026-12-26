# YabaiJS

A type-safe WhatsApp application framework with declarative commands, plugins,
Prism context inference, compiled execution, conversations and interchangeable
WhatsApp adapters.

**2.0.0-alpha.2 — Composable applications (development prerelease).** No native SDK is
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

| Package | State in alpha.2 |
| --- | --- |
| `yabai` | Independent core candidate |
| `@yabaijs/baileys-adapter` | Extracted normalized implementation; local package |
| `@yabaijs/memory-adapter` | Offline testing adapter; local package |
| `@yabaijs/zapo-adapter` | Planned, not implemented |

No npm publication is performed by this change.

## Development

Use Node.js 24 or the repository's supported newer environment.

```sh
npm ci
npm test
npm run test:core
npm run test:transport-package
npm --prefix packages/adapter-baileys install --ignore-scripts
npm run test:adapter-sdk
```

The root tests intentionally run without installing a native SDK. The adapter
suite and clean-consumer smoke tests require network access to install dependencies.
See [transport contract](src/transport/contract.ts) and [adapter README](packages/adapter-baileys/README.md).

License: MIT.
