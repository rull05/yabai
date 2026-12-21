# Transport boundary (v1.17.0)

## Status

This release introduces a portable **runtime** entry point and a normalized adapter contract. It is an incremental extraction, not completion of all Transport work packages. The original `yabai` entry still installs the native Baileys codecs and adapter; existing authentication, message, group and response APIs remain available there. `yabai/core` can run normalized text applications without loading or installing Baileys at runtime. `yabai/transport` exposes the standalone contract without Baileys type imports. The core's compatibility context/message/socket declarations still reference Baileys types; a full consumer TypeScript build without Baileys types is **not supported yet**. No real wwebjs or Whatsmeow implementation is shipped.

## Entry points

| Entry | Purpose | Baileys runtime |
| --- | --- | --- |
| `yabai` | Existing native application entry and all common exports | Required |
| `yabai/core` | Shared command engines and normalized adapter construction | Not required for normalized adapter |
| `yabai/transport` | Transport contract and unsupported-operation error | Not required |
| `yabai/baileys` | Native adapter factory | Required |

The package's historical `yabai/dist/*` paths are retained for compatibility, but direct internal imports do not initialize the legacy codec. Use the documented root for native operations. Existing Baileys authentication and scaffolds use the root unchanged. Both entry points export the same Command/Yabai classes; importing the legacy entry installs the native codec once for that module instance, including shared helper calls. The normalized bridge emits a deliberately limited native-compatible wire shape. The portable codec is not an alternative implementation of Baileys' full message normalization.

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

Unsupported operations throw `TransportUnsupportedError` at the bridge boundary. Existing boolean moderation convenience methods can translate a thrown backend failure to `false`. Do not return fabricated group state or successful receipts for unsupported operations. The compatible `ctx.conn`, `app.baileys`, and `YabaiMessage.webMessage` remain typed as native shapes; for a normalized adapter these are **limited internal facades**, not real native sockets or protobuf messages. Do not call raw native operations on them. `app.transportInfo` and the optional `manifest.transport` expose only the normalized adapter name and implemented capability categories. Legacy manifest output is unchanged except for the framework version.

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
npm test
npm run benchmark:transport
npm run test:transport-package
npm run test:scaffold
npm audit
npm audit --omit=dev
```

`tests/transport.test.mjs` exercises the portable entry without importing the native entry; the import-denial subprocess forbids resolution of Baileys. `tests/transport-legacy.test.mjs` checks coexistence. The new package smoke test packs the built package and installs only production required dependencies into a fresh directory, verifies Baileys cannot resolve and executes a command using `yabai/core`. This needs actual registry dependencies; it is a local release gate. `benchmarks/transport.mjs` compares normalized bridge dispatch and native-shaped synthetic dispatch with identical compiled/Prism workloads and a native codec installed in both paths. It excludes network latency and uses alternating rounds; it is not a benchmark of alternative real WhatsApp libraries.

## Remaining Transport gates

Before claiming complete transport independence or advancing to a stable v2.0 API:

1. Extract neutral message/context/socket/cache declarations and verify `yabai/core` type-checks without Baileys installed. Remove native type references from its public declaration graph.
2. Replace the compatibility wire/facade internally with a neutral envelope and response contract; support normalized quoted/media/interactive content, cancellation, capabilities and reconnect lifecycles. Separate optional FFmpeg/media integration.
3. Move the native adapter behind the same complete contract and validate real authentication, groups, responses, logout, reconnect and shutdown. Keep migration compatibility where justified.
4. Build and independently test wwebjs and Whatsmeow adapters (Go bridge protocol/lifetime still to be specified). No real alternative backend support is claimed here.
5. Finish independent consumer installation/type checks, choose package/workspace boundaries and publish only with permission.

A focused Transport continuation is preferable to treating these items as finished or deferring all of them to general Refinement.

### Candidate evidence

- Node v22.16.0: 237/237 runtime cases passed (224 existing, 13 new), using external dependency mocks and real `node:sqlite`.
- All 12 portable tests passed after physically removing the Baileys mock; one additional legacy/coexistence test requires the native entry. The subprocess import-denial test independently forbids Baileys resolution.
- TypeScript 5.8.3 partial checks and declaration emit report the same 51 baseline dependency-related diagnostics plus three missing Baileys declarations in new files. Full TypeScript 7 checks are not verified. Offline `npm ci` fails on uncached `xtend@4.0.2`; `npm pack` invokes `prepare`, which also fails in this environment. Real consumer install and audit remain outstanding.
- Synthetic compiled/Prism benchmark (5 x 5,000 messages, alternating order, mocked external dependencies): private hit 24.717 vs 24.662 µs, group hit 55.750 vs 56.678 µs, group miss 2.216 vs 2.963 µs (native-shaped vs normalized bridge). These are single-run medians, not release thresholds.
