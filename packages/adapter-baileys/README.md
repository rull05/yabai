# @yabai-js/adapter-baileys

The normalized Baileys adapter for Yabai. It is available as a local tarball; this package is not published to npm.

```ts
import { Yabai } from 'yabai/core'
import { createBaileysTransport } from '@yabai-js/adapter-baileys'
import { useMultiFileAuthState } from 'baileys'

const auth = await useMultiFileAuthState('auth_info')
const transport = createBaileysTransport({
    auth,
    identity: { id: '<your canonical WhatsApp phone or LID JID>' },
})
const app = new Yabai({ transport }).usePrefix('!')
    .command('ping', c => c.action('pong'))
await app.run()
```

The adapter checks the socket's account identity before accepting events. The app should call `await app.stop()` during shutdown. Version 1.17.7 includes the shared Yabai v1.18.4 [connection lifecycle](../../docs/CONNECTION-LIFECYCLE.md) fixes. Supported operations and known limitations are in the repository's [transport guide](../../docs/TRANSPORT.md).

Run `npm run build` and `npm run build:adapter-baileys` from the repository root. Pack with `npm pack` and `npm pack ./packages/adapter-baileys`, then install both tarballs and Baileys together. `npm run test:adapter-sdk` verifies this installation without logging into WhatsApp.

Existing `yabai/baileys` and legacy `new Yabai({ auth })` users do not have to install this package. Text-only portable consumers still need neither Baileys nor this package.

The native consumer smoke test enables `skipLibCheck` for declarations shipped by Baileys RC and its Rust bridge. The portable consumer gate runs without that setting.
