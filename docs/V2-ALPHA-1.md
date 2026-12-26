> Historical alpha.1 notes: for current workspace paths and build instructions, see [alpha.3](V2-ALPHA-3.md).

# 2.0.0-alpha.1 — Core independence

Base: v1.18.4 (`5b881f4a8a66861be3e77977a00e571403216bd8`). Breaking changes are intentional.

## Architecture

- Root `yabai` exports the normalized application runtime only. The former `yabai/core` and `yabai/baileys` entry points and unrestricted deep exports are removed; `yabai/transport` and `yabai/cli` remain explicit exports.
- All instances require a `TransportAdapter`. Native auth, socket factories, raw native connection methods, and mutable global protocol registration are removed.
- Message media/forwarding use adapter-owned references. Unsupported operations continue to throw `TransportUnsupportedError`. Native relay and download fallbacks are gone.
- Group caches are instance-local maps. Participant-index caches are keyed by application as well as metadata.
- Native Baileys code, optional MongoDB/PostgreSQL authentication stores, and QR dependencies are owned by `packages/adapter-baileys`.
- The root package has no Baileys, Zapo, or native auth-store dependency. The adapter is installed and built separately in alpha.1; workspace consolidation is deferred.
- Root tests use a lifecycle-only fixture adapter where direct framework dispatch is being tested; transport conformance tests exercise real normalized ingress. Native lifecycle, pairing and normalized transport tests live in the Baileys adapter package. Legacy-only tests are retired, with overlapping normalized behavior covered by existing transport/conformance tests.
- Pairing currently belongs in the adapter factory options; a common authentication/lifecycle contract is deferred. The scaffold generates an inspectable application; users must supply an actual adapter in the bootstrap before connecting.

## Account identity

The Baileys factory requires no `identity` or `expectedIdentity` option. It discovers the account from the authenticated socket. The core reads `TransportAdapter.identity` after `start()` resolves, then keeps a validated snapshot for that run. Adapters must reject account changes during reconnect. The memory adapter still accepts a synthetic identity for offline fixtures.

## Adapter naming convention

Each native adapter package exports `createTransport(options)` and its own `TransportOptions` type. The package name identifies the implementation; the returned value implements the public Yabai `TransportAdapter` contract. The options are adapter-specific, not necessarily interchangeable. The Baileys-specific factory name is removed; Zapo will follow the same convention.

## Breaking changes

Replace `new Yabai({ auth })` with `new Yabai({ transport })`. Replace `app.baileys` with `app.connection`; there is no native socket available through core. Move `usePairing` configuration and native socket options into the selected adapter. `useCaches` is removed. Change portable imports from `yabai/core` to `yabai`, and native adapter imports to `@yabaijs/baileys-adapter`. Native payloads are not part of the framework API. `create-yabai` uses the explicit `yabai/cli` export.

## Release gates (must run before tagging)

1. `npm ci` from the repository root (no SDK installed).
2. `npm test` and `npm run test:core`.
3. `npm run test:declarations`, `npm run test:transport-package`, and `npm run test:scaffold`.
4. `npm --prefix packages/adapter-baileys install --ignore-scripts` then `npm run test:adapter-sdk`.
5. Verify both independent package tarballs and the application switching/isolated lifecycle tests.

This patch is a prerelease candidate, not proof of runtime compatibility. The full suite requires registry access and the project's dependency versions. Do not release until all gates pass. Existing v1 guides and roadmap documents describe the previous runtime and will need updating.

## Next

Alpha.2: monorepo package/build boundaries and reproducible per-package dependency locks. Alpha.3: stabilize adapter SDK including normalized authentication/connection lifecycle. Alpha.4: complete Baileys adapter conformance. Alpha.5: Zapo adapter implementation. Do not add SDK-specific branches back into core.
