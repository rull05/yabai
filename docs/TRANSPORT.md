# Transport — Standalone Baileys Adapter (v1.17.6 development)

> **Alpha.3 update:** See [workspace guide](V2-ALPHA-3.md) for the current package layout and build commands.

> **Alpha.1 update:** The examples below use the independent v2 root and adapter factory. The remaining v1 history, entry-point table, capability comparison and migration discussion are archival; see [v2 architecture](V2-ALPHA-1.md) for the current contract.

## Status

v1.17.6 builds the normalized adapter as a standalone [`@yabai-js/adapter-baileys` package](../packages/baileys-adapter/README.md). It uses only the public `yabai/transport` contract and Baileys, and does not load the legacy entry or its codec registration. Both the standalone and built-in factories use the same source. The package is tested by installing local tarballs; it has not been published to npm.

The tagged v1.17.3 release adds the standalone [memory adapter](../packages/memory-adapter/README.md) and a [reusable transport conformance suite](../packages/adapter-testkit/index.mjs). The adapter implements the same public contract as external adapters, depends on Yabai only as a peer, and has no native runtime imports. For the independent tarball and strict consumer type check, run `npm run test:adapter-sdk`. v1.17.4 began the native migration through an opt-in factory; live WhatsApp checks are still open.

v1.17.2 adds normalized quotes, mentions, media and selections. Optional operations cover media upload and download, button/list sends, message mutations and forwarding. Text-only adapters need no changes. Normalized content is read from its own envelope rather than through the legacy Baileys codec; existing native callers retain their compatibility path. Native migration continues in v1.17.4.

v1.17.0 introduced a portable runtime and normalized WhatsApp adapter contract. v1.17.1 replaces transitive Baileys imports in the portable **source and declaration graph** with Yabai-owned types. The existing root still initializes native Baileys support. The `yabai/core` and `yabai/transport` entry points need neither Baileys runtime code nor its declarations for the supported normalized operations. Yabai remains WhatsApp-specific: canonical JIDs, PN/LID aliases, groups and participants are intentionally retained. The goal is library independence, not Telegram/Discord portability.

The core now owns `MessageEnvelope`, `MessageKey`, `MessageBody`, `MessagePart`, `MessageContent`, `MessageSendOptions`, `GroupMetadata`, `GroupParticipantData`, `RuntimeConnection` and `RuntimeConnectionLifecycle`. The bridge constructs these without pretending they are `WASocket` or `WAMessage`. Native SDK type references and conversions remain confined to native adapter/auth modules. The legacy codec registration remains a process-local compatibility mechanism; normalized traffic no longer uses it to decode message content, and adapter-owned native behavior remains subsequent work. No alternative real WhatsApp adapter is shipped yet.

## Entry points

| Entry | Purpose | Baileys runtime |
| --- | --- | --- |
| `yabai` | Existing native application entry and all common exports | Required |
| `yabai/core` | Shared command engines and normalized adapter construction | Not required for normalized adapter |
| `yabai/transport` | Adapter contract, owned compatibility types and unsupported-operation error | Not required |
| `yabai/baileys` | Native adapter factory and typed native socket access | Required |

The package's historical `yabai/dist/*` paths are retained for compatibility, but direct internal imports do not initialize the legacy codec. Use the documented root for native operations. Existing Baileys authentication and scaffolds use the root unchanged. Both entry points export the same Command/Yabai classes; importing the legacy entry installs the native codec once for that module instance, including shared helper calls. The normalized bridge emits a deliberately limited Yabai-owned compatibility shape. The portable codec is not an alternative implementation of Baileys' full message normalization. Native-only compatibility behavior continues to use the native codec if the root has initialized it.

## Adapter example (local, no WhatsApp connection)

```ts
import { Yabai, type TransportAdapter, type TransportIngress } from 'yabai'

let ingress!: TransportIngress
const adapter: TransportAdapter = {
    name: 'local',
    identity: { id: '9@lid' },
    async start(value) { ingress = value },
    async stop() {},
    async sendText(request) {
        console.log(request.text)
        return { id: 'out-1' }
    },
}

const app = new Yabai({ transport: adapter })
    .usePrefix('!')
    .command('ping', c => c.action('pong'))
    .compile().prism()

await app.run()
await ingress.receive({ id: 'in-1', chatId: '1@lid', sender: { id: '1@lid' }, text: '!ping' })
await app.stop()
```

Adapters own their authentication, transport resources, event normalization and trusted identity mapping. `identity` must be available once `start` resolves; it is snapshotted for that application run and must remain stable until stop. The constructor requires a transport adapter; native authentication belongs in the adapter. `start(ingress)` must resolve once ready and must not await ingestion inside startup. Deliver messages after `app.run()` settles (managed startup does not admit messages before it finishes). `stop()` must be idempotent, settle its own resources, and may be called following partial startup failure. A stop requested while start is pending waits for start to settle; there is no forced interruption of a hung transport start. Failed cleanup blocks restart until successful cleanup (managed application phase rules also apply). Old-generation callbacks are ignored. Adapters must not reuse a live instance across applications.

## Opt-in normalized Baileys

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

The factory waits for the socket to open and discovers the authenticated account identity from Baileys. No identity is required in the adapter options. If a reconnect does not report the same account and known aliases, it is rejected. The initial connection has an optional `startupTimeout` (defaults to two minutes). On reconnect, the adapter verifies identity again and invalidates the core group cache. For logout cleanup, supply `removeCreds` through your auth provider if needed; use `app.stop()` between runs. The shared v1.18.4 [connection lifecycle](CONNECTION-LIFECYCLE.md) documents retry decisions, ordered auth writes and startup failure diagnostics.

This path normalizes text, mentions, button/list selections, incoming reactions and group snapshots. Text replies quote the original native message while it remains in the bounded, per-connection cache (1,024 entries). Missing quotes reject explicitly. v1.17.5 adds ordinary image, video, audio, sticker and document messages, with native upload and buffer/stream downloads. Wrapped view-once or expiring media is not exposed on this path. Media references are scoped to the original chat and message, and are invalidated on cache eviction or reconnect. The same cache backs edits, deletes, reactions, pins and forwarding; the adapter verifies the stored sender and uses the original native key. Unsupported media fields reject rather than being dropped (for example, audio captions). Inbound protocol edits, quoted-message hydration and interactive sends remain on the legacy path. Group moderation checks the per-participant status returned by Baileys; some changes can already have happened if the server reports a partial failure.

Verification uses synthetic sockets through the public factory and core application. It exercises batching, reconnect, logout, startup failures, permission cache invalidation and shutdown, without credentials. This is not live WhatsApp verification. The standalone package is available through a local tarball; no npm release has been published.

## Capability matrix

| Capability | Normalized adapter | Native Baileys |
| --- | --- | --- |
| Text receive/send | Required | Existing |
| Same-batch collector delivery | `receiveBatch` | Existing |
| Quoted reply and mentions | `sendText` receives `quoteId`/`mentions`; adapter must honor or throw | Existing |
| Group metadata and roles | Optional `groupMetadata` | Existing |
| Group add/remove/promote/demote | Optional `groupParticipantsUpdate` | Existing |
| Group settings and invite code | Optional methods | Existing |
| Inbound reactions and membership | `reaction` / `membership` | Existing |
| Incoming quoted text/media, mentions and button/list selections | Optional fields in normalized ingress | Existing native behavior |
| Media send/download | Optional `sendMedia` and `downloadMedia` | Existing native behavior |
| Outbound button/list choices | Optional `sendInteractive` | Existing native payload path |
| Edit, pin/unpin, delete and outgoing reaction | Optional `mutateMessage` | Existing native behavior |
| Forward | Optional `forwardMessage`; unchanged messages only | Existing native behavior |
| Native pairing, socket, auth API | Unsupported | Existing |

Unsupported operations throw `TransportUnsupportedError` at the bridge boundary. Existing boolean moderation convenience methods can translate a thrown backend failure to `false`. Do not return fabricated group state or successful receipts for unsupported operations. The core `ctx.conn`, `app.connection.connection`, and `YabaiMessage.webMessage` are now typed as Yabai-owned interfaces, not native SDK objects. `app.baileys` remains a deprecated alias of `app.connection` for migration. `app.transportInfo` and the optional `manifest.transport` expose only the normalized adapter name and implemented capability categories. Legacy manifest output is unchanged except for the framework version.

## Migration from 1.17.0

- Portable code imports `Yabai`, `Command`, and adapter types from `yabai/core` or `yabai/transport`. `conn` now exposes only the shared operation surface. `webMessage` exposes only the compatibility fields that core reads. The message body is not an exhaustive protobuf schema; native fields outside the owned shape are not promised by the portable API.
- Use `app.connection` for connection lifecycle inspection, rather than `app.baileys`. `app.run()` / `app.stop()` remain the normal lifecycle APIs.
- Native-only socket operations use `getBaileysSocket(app)` from `yabai/baileys`. It returns `null` while disconnected, rejects normalized transports and rejects custom connection objects not issued by the native adapter. `isBaileysSocket(conn)` narrows a connection to the native `WASocket` type when the native adapter issued it. Native SDK methods are not type-erased into portable contexts.
- The root `yabai` still exports the native `AuthState` type. `yabai/core` retains an opaque legacy-auth compatibility type (`state: unknown`), not a portable authentication implementation. Adapters own authentication. `YabaiConfig` retains opaque extension options, but native SDK-specific option checking is no longer inferred from the core; explicitly type native configuration at the adapter boundary. Do not supply `auth` through config extensions.
- `YabaiWASocket`, `BaileysConnection`, and `BaileysConnectedCallback` remain compatibility aliases to the owned shared interfaces. Native-specific fields previously inferred through these types must be migrated. Native-only code should import SDK types only within adapter-specific modules.
- Media payload extensions are opaque in `MessageContent`; this is a transitional compatibility interface, not a complete capability-safe response union. In 1.17.2, normalized adapters receive typed requests from the bridge; unknown native payload fields still reject on the normalized path.

```ts
import { Yabai } from 'yabai'
import { getBaileysSocket } from 'yabai/baileys'

// Inside a running native application:
function nativeSocket(app: Yabai) {
    return getBaileysSocket(app) // WASocket | null
}
```

## Using the v1.17.2 contract

- **Text and selections.** Continue to supply `TransportMessage.text` as text or a media caption (use `''` when absent). An inbound `selection: { kind: 'button' | 'list', id }` uses the ID as message text for routing and conversation collectors; the original choice type is available on `ctx.selection`. A media snapshot and a selection cannot be combined.
- **Quotes and mentions.** Set `quoted` to a one-level message snapshot from the same chat, with its own message ID, sender, and direction. Supply `mentions` as canonical user IDs. Full context exposes them via the existing quote and mention fields; basic Prism handlers still do not hydrate these fields.
- **Media.** Use a `media: { kind, id, mimetype?, fileName?, animated?, viewOnce? }` snapshot. The ID is an adapter-owned reference, not a URL Yabai fetches. `ctx.media` exposes the metadata. `ctx.download()` requests a buffer; `ctx.download('stream')` requests a Node readable stream. `ctx.isDownloadable()` checks whether the normalized message has both a media reference and a download capability. Old references cannot be downloaded after reconnect. Adapters own byte limits, resource cleanup and media access policy.
- **Responses.** Existing typed media fields (for example `ctx.reply({ image: bytes, caption: 'Receipt' })`) become a typed `TransportMediaSend` with one media source, the destination and optional quote/mentions. To download an outbound attachment later, return `mediaId` with the delivery receipt. Send choices with `ctx.send({ interactive: { kind: 'button', text: 'Confirm?', choices: [{ id: 'yes', title: 'Yes' }] } })`. IDs must be nonempty and unique. Adapters enforce their backend's limits on choices, MIME types and media sources.
- **Message operations.** Edit, delete, react/unreact and pin/unpin map to discriminated `TransportMutation` requests. The adapter must honor the exact target, report unsupported variants and enforce live permissions. The bridge rejects cross-chat mutation targets and edits of incoming messages. Forwarding via `ctx.resend({}, { to })` sends the original message reference and returns a new envelope. Modifying forwards, forwarding view-once media, raw relays and arbitrary native send options are not supported by the portable path.
- **Optional dependencies.** Passing a media source to an adapter does not require FFmpeg. The legacy `response()` conversion path still uses FFmpeg when needed; `fluent-ffmpeg` is now an optional dependency loaded only on conversion. Portable text and media pass-through work without it.
- **Scope.** Capability names indicate the adapter implements the optional method, not that every chat or message permits the operation. Omitted operations throw `TransportUnsupportedError`; no text fallback or fabricated success is used. Transport-specific interruption of in-flight I/O, native codec ownership, and dedicated adapter packages are not part of this candidate.

## Identity, security and cache behavior

- Use canonical numerical PN (`@s.whatsapp.net`), LID (`@lid`) and group (`@g.us`) JIDs. Device suffixes must be normalized by the adapter. A phone alias, when present, must be a PN and cannot contradict a primary PN. These are WhatsApp-specific normalized identifiers, not a general arbitrary chat-ID protocol.
- Each inbound message has a nonempty stable ID; private chat/actor identity must agree. `fromMe` must correspond to the authenticated identity. The adapter is responsible for authenticating all inbound events and proving LID/PN associations. Workflow ownership continues to use the captured original source and replay IDs.
- Group metadata requires valid unique primary/alternate identities and explicit roles. Conflicting participant aliases are rejected when group context is built. Group commands without sufficient metadata fail closed. Basic Prism commands do not fetch group metadata unnecessarily.
- Normalized group caches are owned by the app. `useCaches` is unsupported for this mode. Call `invalidateGroup` whenever a group identity, role or metadata changes; `membership` and successful or failed group mutations also invalidate. Invalidated in-flight fetches cannot write stale results. Restart clears the cache. Previously hydrated execution snapshots are not revoked; critical long-running workflows must recheck permissions before mutations. The cache remains unbounded and event-driven, not a distributed authoritative permission database.
- Keep inbound reaction IDs distinct and stable; collectors match actor, chat and target. Reaction removals do not resolve a waiting collector. `receiveBatch` preserves normal message order but permits matching collector answers to bypass blocked admission. Do not send duplicate ordinary messages unless the adapter deliberately accepts the existing duplicate-dispatch semantics.
- Scheduler and managed shutdown retain their original guarantees. Adapter events after disconnect starts are ignored. Live authentication and native reconnect behavior remain unverified.

## Verification

```bash
npm ci --ignore-scripts
npm run build
npm run test:types
npm run test:declarations
npm run test:core
npm test
npm run benchmark:transport
npm run test:transport-package
npm run test:adapter-sdk
npm run test:scaffold
npm audit
npm audit --omit=dev
```

`tests/transport.test.mjs` exercises the portable entry without importing the native entry; the import-denial subprocess forbids resolution of Baileys. `tests/transport-legacy.test.mjs` checks coexistence. `npm run test:core` type-checks the portable source closure and emits the portable declarations into a temporary directory, rejecting native adapter/auth files and Baileys imports. The package smoke test packs the built package and installs required dependencies plus Node typings into a fresh directory with optional dependencies omitted. It verifies Baileys cannot resolve, executes a command, type-checks and emits consumer declarations with `skipLibCheck: false`. The full package build still includes native adapter sources, so it requires the development dependencies; `test:core` is the source-only portable check. Real package installation needs registry dependencies and is a local release gate. `benchmarks/transport.mjs` compares normalized bridge dispatch and native-shaped synthetic dispatch with identical compiled/Prism workloads and a native codec installed in both paths. It excludes network latency and uses alternating rounds; it is not a benchmark of alternative real WhatsApp libraries.

## Remaining Transport gates

1. **1.17.1 — Core Independence:** tagged on the repository; owned compatibility types and neutral declaration closure.
2. **1.17.2 — Adapter Contract (tagged):** normalized media, interactive and message-operation contract; lazy optional legacy media conversion. The legacy facade remains for existing callers.
3. **1.17.3 — Adapter SDK (tagged):** memory adapter, reusable conformance and independent consumer install.
4. **1.17.4 — Normalized Baileys (tagged):** opt-in native text and group path over the adapter contract.
5. **1.17.5 — Native media and message operations (tagged):** media and cached native message operations on the normalized path.
6. **1.17.6 — Standalone Baileys Adapter (in development):** separate package, public contract dependency, and clean-install verification. Controlled live verification remains open.
7. **1.18.0 — Refinement:** production hardening, performance, dependency review and reliability before 2.0.0.

Alternative WhatsApp libraries (wwebjs, Whatsmeow, official Cloud API where suitable) are future adapter opportunities, not requirements before v2.0.0. No Telegram/Discord or universal messaging expansion is in scope. Do not claim production support for an adapter without its own conformance and integration evidence.

### Candidate evidence (1.17.1)

- Node v22.16.0: 239/239 runtime tests passed with recreated external dependency mocks and real `node:sqlite`; 13 portable runtime tests pass with the Baileys mock physically removed.
- TypeScript 5.8.3: `test:core` passed with Baileys absent and emitted 75 declaration files (including the consumer fixture) without native adapter/auth files or Baileys imports. A separate simulated consumer directory containing emitted declarations and Node typings, without Baileys, passed strict type-check and declaration emission with `skipLibCheck: false`.
- Offline `npm ci` still fails on uncached `xtend@4.0.2`; native SDK/database typings are unavailable. Full project build, type and declaration checks with the actual TypeScript 7 dependencies, real package installs, scaffold gate, audit and live WhatsApp integration remain local verification gates. Source outside the native adapter/auth modules passed the core-only compiler using recreated dependency declarations. No mock dependencies are shipped.
- Synthetic transport benchmark (Node v22.16.0; 5 × 5,000 messages, mock dependencies, native codec installed): private hit 31.551 vs 38.322 µs, group hit 83.329 vs 83.930 µs, group miss 2.734 vs 3.677 µs (native-shaped vs normalized). Single-run medians do not prove a performance regression or improvement compared with other environments. Both paths share the same engine.

### Candidate evidence (1.17.2)

- Node v24.22.2, installed dependencies: 242 runtime tests passed, including normalized media/selection contracts and native coexistence. TypeScript build, type assertions and declaration emission passed. The portable declaration graph has 76 files and no Baileys imports.
- Fresh consumer installation with optional dependencies omitted ran portable text and media with neither Baileys nor `fluent-ffmpeg` installed. Strict consumer declarations and all four scaffold smoke builds passed. Full and production-only npm audits both reported zero known vulnerabilities.
- The synthetic compiled/Prism benchmark (5 rounds of 5,000 messages, no network) measured tagged v1.17.1 → candidate normalized medians of 70.25 → 36.08 µs for private hits, 62.16 → 77.96 µs for group hits, and 2.71 → 2.79 µs for group misses. Native-shaped control timings also varied substantially between runs; these figures do not establish a speedup or regression. Live WhatsApp behavior was not exercised.
