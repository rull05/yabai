# @yabaijs/baileys-adapter

The normalized Baileys adapter for Yabai. It is available as a local tarball; this package is not published to npm.

```ts
import { Yabai } from 'yabai'
import { createTransport } from '@yabaijs/baileys-adapter'
import { useMultiFileAuthState } from 'baileys'

const auth = await useMultiFileAuthState('auth_info')
const transport = createTransport({
    auth,
})
const app = new Yabai({ transport }).usePrefix('!')
    .command('ping', c => c.action('pong'))
await app.run()
```

The public factory is `createTransport(options)` with the exported `TransportOptions` type. Its options are Baileys-specific; all native adapter packages should follow this naming convention.

The adapter discovers the authenticated account identity before accepting events and rejects account changes during reconnect. Pairing is configured in adapter options (`pairing: { number, onCode }`); credentials belong to the adapter. Call `await app.stop()` during shutdown.

From the repository root, build Yabai, install adapter dependencies (`npm --prefix packages/adapter-baileys install --ignore-scripts`), then run `npm run build:adapter-baileys`. Pack core and adapter separately and install their tarballs together. The adapter is not published by this patch. Optional native auth stores are available from `./auth/mongodb` and `./auth/postgres`.
