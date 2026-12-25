# Message operations — v1.18.3

Live integration exposed a `this` binding failure when a command destructured `reply` from its message context. This release supports both `ctx.reply('Pong!')` and `const { reply } = ctx; await reply('Pong!')` in dynamic and compiled execution.

```ts
.command('ping', cmd => cmd.action(async ({ reply }) => {
    const start = performance.now()
    const { edit } = await reply('Pong!')
    await edit(`Pong! ${(performance.now() - start).toFixed(2)} ms`)
}))
```

The measurement is time to resolve the send operation, not recipient delivery or edit round-trip time. It requires edit support in the selected adapter.

## Binding contract

The built-in `send`, `reply`, `edit`, `delete`, `react`, `unreact`, `pin`, `unpin`, `resend`, and `download` operations are bound lazily. Their cached functions are stable per message receiver and are kept in weak maps, not in own instance fields. Normal and deferred Prism clones therefore do not copy a binding to the source receiver. A returned outgoing message has its own bindings. Prototype instrumentation is supported; explicitly overridden or subclass-specific methods remain the implementer's responsibility. Other methods (including `clone`, `serialize`, and chat/participant methods) retain normal JavaScript receiver semantics. A retained bound operation retains its message context; it is not a new authorization or cancellation boundary. Do not retain message contexts beyond their intended lifetime.

Auto-generated mentions are added to a shallow payload copy instead of mutating an object provided to `send` or `reply`. Explicit nonempty mentions and existing document-caption behavior are preserved. This does not deep-copy media streams, buffers, nested objects, or native payload extensions, and does not guarantee that a third-party adapter will not mutate those values.

## Verification

- `node --test tests/message-binding.test.mjs`: regression cases for send/edit, concurrent redirects, ordinary and deferred clones, frozen text and caption payloads, explicit mentions, and mutation targets.
- `npm run benchmark:message-binding`: synthetic message construction, first access, cached lookup and clone access. These are local runtime costs, not network throughput or a guarantee of no regression.
- `npm test`, `npm run test:types`, `npm run test:declarations`, `npm run test:core`, `npm run test:adapter-sdk`, `npm run test:transport-package`, `npm run test:scaffold` and fresh npm audits are release gates.
- Live smoke: owner ping, edited reply, destructured reply/edit, echo, error handling, async handler, non-owner denial, disconnect/reconnect, and fresh pairing in a separate auth database. Keep privileged commands and authentication data out of test logs. The framework patch does not change user application code or authorization policy.

The supplied working tree already pins Baileys 7.3.0; no dependency version is changed by this patch. Native compatibility, live send/edit, installed-dependency builds and security audit must still be verified in the maintainer's workspace.
