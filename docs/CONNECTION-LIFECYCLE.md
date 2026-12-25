# Connection lifecycle — v1.18.4

This refinement uses the same socket lifecycle in the legacy native adapter, `yabai/baileys`, and the standalone `@yabai-js/adapter-baileys` (independent package version 1.17.7). The core transport contract, application guard and command API are unchanged. Baileys 7.3.0 remains pinned for development.

## Reconnect ownership

Yabai owns native socket recreation. Baileys 7.3.0 supports an alternate lifecycle with `autoConnect: false`, but Yabai does not use that mode. Socket construction explicitly sets `autoConnect: true`; providing `autoConnect: false` through the legacy adapter's configuration rejects before construction rather than silently creating an unopened socket. Do not configure Baileys' own reconnect policy when using this adapter. See [Baileys connection lifecycle](https://baileys.wiki/concepts/connection).

| Disconnect status | Yabai action |
| --- | --- |
| 401 (logged out) | Stop automatic retry; call optional `removeCreds` after accepted credential writes finish |
| 403 (forbidden), 411 (multidevice mismatch), 440 (connection replaced) | Stop automatic retry; preserve auth storage |
| 515 (restart required) | First retry in an uninterrupted failure streak is immediate; repeated failures back off |
| Other or unknown | Retry with exponential delay, capped at 30 seconds |

An open event resets the backoff. The policy is deliberately conservative about unknown statuses: retries are not count-limited, and their delay is capped, not the total number. After a terminal close, diagnose the status before explicitly restarting. For logout, a fresh auth provider may be required; the existing in-memory state is not reset by this adapter. Do not delete a working database to test pairing. The normalized transport reports terminal status failures during startup rather than waiting for the startup timeout. Legacy `app.run()` still resolves after socket setup, not after authentication. `app.stop()` remains the explicit application shutdown API.

## Credential persistence and startup

Accepted `creds.update` events queue calls to the auth provider's `saveCreds` in order. Writes that began before close are allowed to finish; updates arriving from a stale socket after close are ignored. A failed save is logged without poisoning the subsequent queue. The next socket and explicit shutdown wait for the queued writes, including optional logout cleanup. This serializes calls within one adapter, not across independent applications sharing storage, and does not snapshot mutable credentials or guarantee disk durability. A provider that never settles can delay shutdown or reconnection; providers must resolve or reject their operations.

If observer installation fails, the partially published socket is invalidated and ended. Reconnect callbacks from abandoned generations cannot schedule a retry for a newer session. Duplicate open notifications do not repeat startup callbacks. An asynchronous open hook finishing after stop cannot publish a stale socket.

## Diagnostics

The new close log includes `statusCode`, `retry`, optional `retryDelayMs`, and `registered`. An absent status code means the backend did not provide one. The close diagnostic does not serialize the disconnect error, auth state, QR, pairing code, or account number. Underlying Baileys logs and existing event-error logs are separate; review and redact them before sharing.

If the backend reports `passkeyRequired`, the adapter emits one warning per socket. It does not implement the passkey challenge or attempt to bypass it. Pairing behavior otherwise remains the same as v1.18.2.

## Verification and live release gates

- `node --test tests/baileys-lifecycle.test.mjs tests/baileys-pairing.test.mjs tests/baileys-transport.test.mjs` covers lifecycle, pairing, terminal startup, save ordering and stale event behavior using injected sockets.
- Run the full installed-dependency build, type/declaration checks, runtime suite, package/scaffold smoke tests and audits.
- Live: connect with existing SQLite credentials, send `!ping` and `!binding`, restart cleanly, temporarily interrupt the network in a controlled environment, and verify reconnect plus message ingress. Use a separate auth database and an account you control for fresh pairing. A normal post-pairing 515 should reconnect without rescanning. Do not intentionally trigger bans, account conflicts, or terminal server errors; those cases are covered by simulated tests.
- Keep the existing bot application unchanged. Never share authentication databases, credentials or pairing codes in reports.

Live WhatsApp, the full dependency build, and native package installation are not verified by simulated tests.
