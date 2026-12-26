# YabaiJS

A type-safe WhatsApp application framework with declarative commands, plugins,
Prism context inference, compiled execution, conversations and interchangeable
WhatsApp adapters.

**2.0.0-alpha.1 — Core independence (development prerelease).** No native SDK is
required by `yabai`. The only supported constructor is `new Yabai({ transport })`.
This is an intentional breaking release; v1 documentation is historical until
updated. See [alpha.1 migration and verification](docs/V2-ALPHA-1.md).

## Application

```ts
import { Yabai, type TransportAdapter } from 'yabai'

export function createApp(transport: TransportAdapter) {
    return new Yabai({ transport })
        .usePrefix('!')
        .command('ping', c => c.action('Pong!'))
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

| Package | State in alpha.1 |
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
