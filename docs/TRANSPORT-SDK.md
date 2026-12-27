# Transport SDK (alpha.6)

Implement `TransportAdapter` from `yabai/transport`. Export a factory named
`createTransport` and an adapter-specific `TransportOptions` interface. The
root app owns the adapter; transport-free plugins never create connections.
No native library is required by the core.

## Lifecycle

`start(ingress)` resolves only after authentication and discovery of the bot's
canonical identity. `identity` must then be stable until `stop()`. Do not await
or deliver ingress inside startup. `stop()` must be idempotent and release
native resources, timers and subscriptions. A terminal failure requires a
stop before another run. Never silently replace the authenticated account.

After startup, use `ingress.connectionState?.({ state: 'reconnecting' })` on
transient disconnect, `ready` after the same account reconnects, or `failed`
with `AUTHENTICATION`, `ACCOUNT_CHANGED`, or `CONNECTION_LOST` for terminal
failure. Report reconnecting before replacement; discard stale native callbacks
and operations. Core rejects new transport operations while unavailable and
invalidates group caches and old media/forward references on reconnect.
The app remains responsible for stopping after terminal failure.

```ts
app.on('transport.state', status => {
    console.log(status.state, status.code)
})
app.requireCapabilities(['text', 'groupMetadata'])
await app.run()
```

`app.transportStatus` is a frozen snapshot; `supports()` and
`requireCapabilities()` inspect implemented operations. `inspectTransport()`
and `requireTransportCapabilities()` are also available from `yabai/transport`.
An optional method is a coarse capability, not a guarantee that every request
will succeed. Unsupported work must throw `TransportUnsupportedError`.
`TransportError` provides stable failure codes for normalized connection failures;
native operation errors may still propagate.

## Authentication and identity

`TransportPairingOptions` provides shared phone-code configuration (`number`,
`onCode`). Baileys accepts `onQr` to override QR rendering; native credential
storage remains adapter-specific. Never log pairing credentials in status events.
No public bot identity option is required. Sender identities use `id` (LID or
PN JID), and optional `phone` (full PN JID). The Baileys adapter consults its
native mapping store for missing inbound sender aliases, with a 250 ms deadline,
32 concurrent native lookups per socket and in-flight deduplication. Missing
or invalid mappings preserve the original address. Public `sender.id`, `jid`,
`lid`, `pn` semantics remain unchanged. This enrichment applies to
incoming messages, reactions and group metadata (within the per-socket lookup budget).

Run `npm run test:adapter-sdk` and use `@yabaijs/adapter-testkit` to verify a
new implementation before publishing. Live protocol tests are separate.

The [Zapo adapter guide](../packages/zapo-adapter/README.md) describes the initial
Zapo client integration. Its intentionally smaller capability set must not be
confused with full Baileys parity.
