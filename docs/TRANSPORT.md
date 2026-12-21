# Transport — Core Independence (v1.17.1)

## Status

v1.17.0 introduced a portable runtime and normalized WhatsApp adapter contract. v1.17.1 replaces transitive Baileys imports in the portable **source and declaration graph** with Yabai-owned types. The existing root still initializes native Baileys support. The `yabai/core` and `yabai/transport` entry points need neither Baileys runtime code nor its declarations for the supported normalized operations. Yabai remains WhatsApp-specific: canonical JIDs, PN/LID aliases, groups and participants are intentionally retained. The goal is library independence, not Telegram/Discord portability.

The core now owns `MessageEnvelope`, `MessageKey`, `MessageBody`, `MessagePart`, `MessageContent`, `MessageSendOptions`, `GroupMetadata`, `GroupParticipantData`, `RuntimeConnection` and `RuntimeConnectionLifecycle`. The bridge constructs these without pretending they are `WASocket` or `WAMessage`. Native SDK type references and conversions remain confined to native adapter/auth modules. The legacy codec registration remains a process-local compatibility mechanism; a complete neutral media/response contract and adapter-owned native behavior are subsequent work. No alternative real WhatsApp adapter is shipped yet.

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
import { Yabai, type TransportAdapter, type TransportIngress } from 'yabai/core'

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

Adapters own their authentication, transport resources, event normalization and trusted identity mapping. `identity` is snapshotted when the app is constructed; create a new app if the authenticated account changes. The constructor rejects mixing native authentication and a normalized adapter. `start(ingress)` must resolve once ready and must not await ingestion inside startup. Deliver messages after `app.run()` settles (managed startup does not admit messages before it finishes). `stop()` must be idempotent, settle its own resources, and may be called following partial startup failure. A stop requested while start is pending waits for start to settle; there is no forced interruption of a hung transport start. Failed cleanup blocks restart until successful cleanup (managed application phase rules also apply). Old-generation callbacks are ignored. Adapters must not reuse a live instance across applications.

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
| Incoming quoted/media/button payloads | Not yet normalized | Existing native behavior |
| Media send/download, edit, pin, delete, outgoing reaction, forwarding | Unsupported | Existing native behavior |
| Native pairing, socket, auth API | Unsupported | Existing |

Unsupported operations throw `TransportUnsupportedError` at the bridge boundary. Existing boolean moderation convenience methods can translate a thrown backend failure to `false`. Do not return fabricated group state or successful receipts for unsupported operations. The core `ctx.conn`, `app.connection.connection`, and `YabaiMessage.webMessage` are now typed as Yabai-owned interfaces, not native SDK objects. `app.baileys` remains a deprecated alias of `app.connection` for migration. `app.transportInfo` and the optional `manifest.transport` expose only the normalized adapter name and implemented capability categories. Legacy manifest output is unchanged except for the framework version.

## Migration from 1.17.0

- Portable code imports `Yabai`, `Command`, and adapter types from `yabai/core` or `yabai/transport`. `conn` now exposes only the shared operation surface. `webMessage` exposes only the compatibility fields that core reads. The message body is not an exhaustive protobuf schema; native fields outside the owned shape are not promised by the portable API.
- Use `app.connection` for connection lifecycle inspection, rather than `app.baileys`. `app.run()` / `app.stop()` remain the normal lifecycle APIs.
- Native-only socket operations use `getBaileysSocket(app)` from `yabai/baileys`. It returns `null` while disconnected, rejects normalized transports and rejects custom connection objects not issued by the native adapter. `isBaileysSocket(conn)` narrows a connection to the native `WASocket` type when the native adapter issued it. Native SDK methods are not type-erased into portable contexts.
- The root `yabai` still exports the native `AuthState` type. `yabai/core` retains an opaque legacy-auth compatibility type (`state: unknown`), not a portable authentication implementation. Adapters own authentication. `YabaiConfig` retains opaque extension options, but native SDK-specific option checking is no longer inferred from the core; explicitly type native configuration at the adapter boundary. Do not supply `auth` through config extensions.
- `YabaiWASocket`, `BaileysConnection`, and `BaileysConnectedCallback` remain compatibility aliases to the owned shared interfaces. Native-specific fields previously inferred through these types must be migrated. Native-only code should import SDK types only within adapter-specific modules.
- Media payload extensions are opaque in `MessageContent`; this is a transitional compatibility interface, not a complete capability-safe response union. Unsupported normalized operations still reject rather than emulate native functionality. Full media/capability typing is planned for 1.17.2.

```ts
import { Yabai } from 'yabai'
import { getBaileysSocket } from 'yabai/baileys'

// Inside a running native application:
function nativeSocket(app: Yabai) {
    return getBaileysSocket(app) // WASocket | null
}
```

## Identity, security and cache behavior

- Use canonical numerical PN (`@s.whatsapp.net`), LID (`@lid`) and group (`@g.us`) JIDs. Device suffixes must be normalized by the adapter. A phone alias, when present, must be a PN and cannot contradict a primary PN. These are WhatsApp-specific normalized identifiers, not a general arbitrary chat-ID protocol.
- Each inbound message has a nonempty stable ID; private chat/actor identity must agree. `fromMe` must correspond to the authenticated identity. The adapter is responsible for authenticating all inbound events and proving LID/PN associations. Workflow ownership continues to use the captured original source and replay IDs.
- Group metadata requires valid unique primary/alternate identities and explicit roles. Conflicting participant aliases are rejected when group context is built. Group commands without sufficient metadata fail closed. Basic Prism commands do not fetch group metadata unnecessarily.
- Normalized group caches are owned by the app. `useCaches` is unsupported for this mode. Call `invalidateGroup` whenever a group identity, role or metadata changes; `membership` and successful or failed group mutations also invalidate. Invalidated in-flight fetches cannot write stale results. Restart clears the cache. Previously hydrated execution snapshots are not revoked; critical long-running workflows must recheck permissions before mutations. The cache remains unbounded and event-driven, not a distributed authoritative permission database.
- Keep inbound reaction IDs distinct and stable; collectors match actor, chat and target. Reaction removals do not resolve a waiting collector. `receiveBatch` preserves normal message order but permits matching collector answers to bypass blocked admission. Do not send duplicate ordinary messages unless the adapter deliberately accepts the existing duplicate-dispatch semantics.
- Scheduler and managed shutdown retain their original guarantees; the normalized bridge does not extend standalone unscheduled execution draining. Adapter events after disconnect starts are ignored. Media capability normalization, auth lifecycle across real backend reconnects and arbitrary native socket compatibility remain unfinished.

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
npm run test:scaffold
npm audit
npm audit --omit=dev
```

`tests/transport.test.mjs` exercises the portable entry without importing the native entry; the import-denial subprocess forbids resolution of Baileys. `tests/transport-legacy.test.mjs` checks coexistence. `npm run test:core` type-checks the portable source closure and emits the portable declarations into a temporary directory, rejecting native adapter/auth files and Baileys imports. The package smoke test packs the built package and installs required dependencies plus Node typings into a fresh directory with optional dependencies omitted. It verifies Baileys cannot resolve, executes a command, type-checks and emits consumer declarations with `skipLibCheck: false`. The full package build still includes native adapter sources, so it requires the development dependencies; `test:core` is the source-only portable check. Real package installation needs registry dependencies and is a local release gate. `benchmarks/transport.mjs` compares normalized bridge dispatch and native-shaped synthetic dispatch with identical compiled/Prism workloads and a native codec installed in both paths. It excludes network latency and uses alternating rounds; it is not a benchmark of alternative real WhatsApp libraries.

## Remaining Transport gates

1. **1.17.1 — Core Independence:** owned compatibility types and neutral declaration closure implemented. Confirm full installed-dependency build and independent package consumer smoke before tagging.
2. **1.17.2 — Adapter Contract:** replace remaining compatibility wire/facade assumptions with a complete WhatsApp-specific message, response, quoted/media and capability contract. Keep the portable APIs honest about unsupported operations; extract optional media integrations and make native codecs adapter-owned.
3. **1.17.3 — Adapter SDK:** migrate Baileys onto the same contract, establish package boundaries, ship an in-memory test adapter and conformance suite, and validate controlled live native authentication, send/receive, metadata, logout, reconnect and shutdown. Verify independent installed consumer builds.
4. **1.18.0 — Refinement:** production hardening, performance, dependency review and reliability before 2.0.0.

Alternative WhatsApp libraries (wwebjs, Whatsmeow, official Cloud API where suitable) are future adapter opportunities, not requirements before v2.0.0. No Telegram/Discord or universal messaging expansion is in scope. Do not claim production support for an adapter without its own conformance and integration evidence.

### Candidate evidence (1.17.1)

- Node v22.16.0: 239/239 runtime tests passed with recreated external dependency mocks and real `node:sqlite`; 13 portable runtime tests pass with the Baileys mock physically removed.
- TypeScript 5.8.3: `test:core` passed with Baileys absent and emitted 75 declaration files (including the consumer fixture) without native adapter/auth files or Baileys imports. A separate simulated consumer directory containing emitted declarations and Node typings, without Baileys, passed strict type-check and declaration emission with `skipLibCheck: false`.
- Offline `npm ci` still fails on uncached `xtend@4.0.2`; native SDK/database typings are unavailable. Full project build, type and declaration checks with the actual TypeScript 7 dependencies, real package installs, scaffold gate, audit and live WhatsApp integration remain local verification gates. Source outside the native adapter/auth modules passed the core-only compiler using recreated dependency declarations. No mock dependencies are shipped.
- Synthetic transport benchmark (Node v22.16.0; 5 × 5,000 messages, mock dependencies, native codec installed): private hit 31.551 vs 38.322 µs, group hit 83.329 vs 83.930 µs, group miss 2.734 vs 3.677 µs (native-shaped vs normalized). Single-run medians do not prove a performance regression or improvement compared with other environments. Both paths share the same engine.
