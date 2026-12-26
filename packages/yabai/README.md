# YabaiJS

Independent, type-safe WhatsApp application framework. Compose reusable plugins
with `new Yabai()` and configure the transport only on the root application.

```ts
import { Yabai, type TransportAdapter } from 'yabai'

export const ping = new Yabai().command('ping', c => c.action('Pong!'))

export function createApp(transport: TransportAdapter) {
    return new Yabai({ transport }).usePrefix('!').use(ping).compile().prism()
}
```

Choose `@yabaijs/baileys-adapter` for Baileys or `@yabaijs/memory-adapter` for
controlled offline testing. Zapo integration is planned. The core owns the
transport contract (`yabai/transport`); it does not depend on any native SDK.

Source and development guide: https://github.com/rull05/yabai

License: MIT.
