# @yabaijs/memory-adapter

A deterministic, in-process WhatsApp transport for testing Yabai applications. It does not connect to WhatsApp or emulate Baileys. This package is currently available as a local tarball, not a published npm release.

```ts
import { MemoryAdapter } from '@yabaijs/memory-adapter'
import { Yabai } from 'yabai'

const adapter = new MemoryAdapter({ identity: { id: '9@lid' } })
const app = new Yabai({ transport: adapter }).usePrefix('!')
    .command('ping', command => command.action('pong'))

await app.run()
try {
    await adapter.receive({ id: 'in-1', chatId: '1@lid', sender: { id: '1@lid' }, text: '!ping' })
    console.log(adapter.drainOutbox()[0].text) // pong
} finally {
    await app.stop()
}
```

Use `receiveBatch` to test batched ingress and `reaction` for incoming reactions. Call `setGroup` to seed or replace group metadata; it invalidates the application's cached group state when connected. Media sends, mutations, and group administration are intentionally absent so tests can exercise unsupported capabilities. Outbound text is captured with its message ID, quote ID and mentions. The outbox and group map each default to 1,024 entries, with independently configurable capacities. A full outbox rejects new sends until drained rather than silently dropping messages. Fixtures persist through stop/start on the same adapter instance; create a fresh instance per isolated test.

From the repository root, run `npm run test:adapter-sdk` for conformance and a clean consumer installation. To build local tarballs, run `npm run build`, `npm run build:adapter-memory`, `npm pack --workspace=yabai`, and `npm pack --workspace=@yabaijs/memory-adapter`, then install the two tarballs together.
