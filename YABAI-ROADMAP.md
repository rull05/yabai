# YabaiJS — Master Development Plan & Roadmap

> Build the ElysiaJS equivalent for WhatsApp applications: a type-safe, declarative, composable, high-performance application framework with a transport-independent core.

| Project information | Value |
| --- | --- |
| Project | YabaiJS (`yabai`) |
| Repository | https://github.com/rull05/yabai |
| License | MIT |
| Roadmap snapshot | 2026-12-21 |
| Latest stable baseline supplied | v1.18.3 — Message Operations |
| Latest supplied stable archive | v1.18.3 — Message Operations |
| Current development milestone | v1.18.4 — Connection Lifecycle (candidate) |
| Next feature milestone | v2.0.0 — YabaiJS |
| Target stable architecture | v2.0.0 — YabaiJS |
| Development language | TypeScript, ESM, Node.js |
| Release strategy | Milestone-driven, not date-driven |

This document expands the repository's `docs/ROADMAP.md` into a master engineering plan. It distinguishes delivered behavior, candidate implementations, planned work, and proposals. API sketches for future releases are design targets, not promises of final signatures. No future milestone is represented as already implemented.

**Historical checkpoint (2026-12-21):** the maintainer supplied `yabai-v1.17.0-stable.zip` (archive revision `ace145fc9dcc87f3f910f10e98cbeba060e3122d`). The v1.17.1 candidate removes Baileys imports from the portable source and declaration graph, introduces owned WhatsApp compatibility types and neutral connection lifecycle access, and confines native type references to adapter/auth modules. All 239 runtime cases passed with mocked external dependencies and real SQLite; 13 portable runtime tests and the 75-file core declaration check passed with Baileys removed. A separate simulated consumer strict declaration build passed without Baileys. Full installed-dependency TypeScript 7, package/scaffold smoke, fresh audit and live native integration remain local gates. See [Transport](docs/TRANSPORT.md). Yabai remains WhatsApp-focused; additional WhatsApp adapters are future work, not v2 prerequisites. Historical work-package plans and measurements remain for reference.

**Previous checkpoint (2026-12-25):** the maintainer supplied the v1.18.2 working tree with Baileys 7.3.0 already pinned in the development dependency and lockfile. Live WhatsApp ingress reached the ping handler; a destructured `reply` lost its receiver. The v1.18.3 candidate binds message I/O lazily per receiver and avoids modifying caller-owned text/caption payloads. See [Message operations](docs/MESSAGE-OPERATIONS.md). Full installed-dependency and live verification remain release gates. No changes to application guards or privileged commands are included.

**Current checkpoint (2026-12-25):** the maintainer supplied `yabai-v1.18.3-stable.zip` (archive revision `d3850b0cdcd60eb3b2710f3892bcc02413ec94b6`). The v1.18.4 candidate fixes the shared Baileys socket lifecycle: explicit reconnect ownership, terminal disconnect handling, bounded backoff delays, ordered auth writes, and startup rollback. See [Connection lifecycle](docs/CONNECTION-LIFECYCLE.md). Native integration and full dependency builds remain local release gates. No changes to application guards or privileged commands are included.

## Contents

1. [Vision and success criteria](#1-vision-and-success-criteria)
2. [Architectural principles](#2-architectural-principles)
3. [Current state and evidence](#3-current-state-and-evidence)
4. [Complete release roadmap](#4-complete-release-roadmap)
5. [Delivered milestones](#5-delivered-milestones)
6. [Immediate release gates](#6-immediate-release-gates)
7. [v1.15.0 — Conversation](#7-v1150--conversation)
8. [v1.16.0 — Manifest](#8-v1160--manifest)
9. [v1.17.0 — Transport](#9-v1170--transport)
10. [v1.18.0 — Refinement](#10-v1180--refinement)
11. [v2.0.0 — YabaiJS](#11-v200--yabaijs)
12. [Target architecture and API](#12-target-architecture-and-api)
13. [Application development architecture](#13-application-development-architecture)
14. [Testing and performance strategy](#14-testing-and-performance-strategy)
15. [Security and reliability](#15-security-and-reliability)
16. [Technical debt and risk register](#16-technical-debt-and-risk-register)
17. [Release workflow and definition of done](#17-release-workflow-and-definition-of-done)
18. [Post-2.0 direction](#18-post-20-direction)
19. [Immediate action checklist](#19-immediate-action-checklist)
20. [Source of truth and roadmap maintenance](#20-source-of-truth-and-roadmap-maintenance)

---

## 1. Vision and success criteria

### 1.1 Why Yabai exists

WhatsApp application developers should be able to describe what an application does without rebuilding routing, validation, authorization, concurrency management, context preparation, and lifecycle handling for every bot.

Yabai is intended to bring the developer experience of a modern application framework to messaging. ElysiaJS is a reference for fluent typing, plugin composition, macros, lifecycle design and execution specialization, not a requirement to reproduce its APIs or internal implementation. Yabai has its own messaging-specific semantics and terminology, including **Prism**, its context inference and lazy resolution engine.

### 1.2 Product objectives

- Type-safe composition from application root to individual command handlers, with inferred state, context, schemas, models and plugins.
- Declarative commands, policies and conversational workflows with minimal boilerplate.
- Fast routing and specialized execution that avoids unnecessary work, not merely impressive microbenchmark numbers.
- Correct concurrency, cancellation, resource ownership and shutdown behavior.
- Transport independence: developers install the WhatsApp adapter they actually use rather than every supported implementation.
- A clear path from a single-file bot to a modular, production-oriented application.
- A complete developer experience: documentation, manifests, project scaffolding, diagnostic tools and reproducible releases.

### 1.3 Practical acceptance target for v2.0

A developer should be able to create, test and deploy a feature-first WhatsApp application with database integration, authentication, moderation, economy or transactional state, an I/O-heavy command, and an isolated registration conversation. The application should have inferred context types, reusable policies, bounded work, trace diagnostics, generated help, and clean shutdown. The same transport-neutral business logic should work through more than one conforming adapter without importing Baileys-specific types.

### 1.4 Non-goals

Yabai is not an HTTP framework, a replacement implementation of the WhatsApp protocol, a sandbox for untrusted plugins, or a distributed job platform by itself. It should not promise forced interruption of arbitrary JavaScript, exactly-once network delivery, or distributed consistency without a supporting storage and coordination system. It should not add abstractions purely to match Elysia feature-for-feature. A messaging transport's actual capabilities and platform restrictions must remain visible.

---

## 2. Architectural principles

### 2.1 The three pillars

| Pillar | Purpose | Current implementation |
| --- | --- | --- |
| Type-safe composition | Accumulate types through fluent declarations | Command and application generics, plugins, state, macros, models, scope |
| Declarative execution | Express behavior as reusable policies | Schemas, guards, authorization, lifecycle controls, parser configuration, scheduling |
| Specialized runtime execution | Prepare work before message processing | Indexed router, closure-based compiler, parser caches, Prism |

### 2.2 Design rules

1. Prefer explicit typed composition over filesystem discovery for the primary application API. Keep dynamic loading as an optional convenience with documented typing limits.
2. Resolve plugin graphs, named models, macro expansion and reusable execution structures at declaration or preparation time when possible.
3. Use the dynamic interpreter as a correctness reference. The compiled engine must not alter validation, authorization, rate limits, lifecycle or response semantics.
4. Keep untrusted message input, current authorization decisions, mutable state and callback results out of declaration caches.
5. Make inheritance explicit. Message scope (`group`, `private`, etc.) is distinct from lifecycle declaration visibility (`local`, `scoped`, `global`). Security policies must never disappear through composition, mounting or redirects.
6. Fail closed on missing identities, malformed declarations, failed validation and authorization uncertainty. Avoid replaying handlers after side effects.
7. Bound queues, caches, recursion, parser work, telemetry and sessions. Prefer cooperative cancellation with truthful resource accounting.
8. Prefer minimal, justified dependencies. Keep optional integrations optional. Verify actual dependency contracts, not just mocks.
9. Measure before optimizing. Report performance under reproducible workloads and expose trade-offs.
10. Prioritize architecture quality over pre-2.0 compatibility, but document every breaking change. After v2.0, follow an explicit public API and semantic-versioning policy.

---

## 3. Current state and evidence

### 3.1 Release status

- **v1.13.0:** historical Trace verification: 175/175 tests and ten benchmark suites with installed dependencies, Node v24.22.2.
- **v1.14.0:** Scheduler delivered; the subsequent Conversation report passes its regression tests and reproduces bounded admission (136 admitted, 376 rejected, peak eight).
- **v1.15.0:** tagged according to the maintainer. Persistent workflows and SQLite are implemented. Latest installed-dependency run: 210/212 tests, zero reported audit findings, build/types/declarations passed.
- **v1.15.1:** stable archive supplied after maintainer reported all tests passed (215 expected).
- **v1.16.0:** Manifest candidate; 9 new runtime cases, 224 total expected; full installed-dependency verification pending.
- **v1.18.0:** proposed hardening release. No live transport integration test has been supplied.

Milestone accounting: 18 of the original 21 feature milestones have core implementations, including the Manifest candidate; v1.15.1 is a corrective patch, not an additional feature milestone. Three feature milestones remain through v2.0.0.

### 3.2 Evidence from the v1.13.0 local verification

| Area | Observed result | Interpretation |
| --- | --- | --- |
| Runtime suite | 175 passed, 0 failed/skipped/cancelled; 8.98 s | Functional regression gate passed |
| Indexed router, 10,005 commands | 12.8404 ms full scan vs 0.0081 ms indexed; 5.5 candidate visits | Strong scaling for the tested workload, not a universal constant-time claim |
| Compiler, plain | 3.149 → 2.996 µs | 4.9% lower latency |
| Compiler, guarded | 3.876 → 3.227 µs | 16.7% lower latency |
| Compiler, structured | 29.593 → 23.802 µs | 19.6% lower latency; zero measured recompilations |
| Macro expansion | 52,000 dispatches; zero runtime expansions | Declaration-time expansion works as intended |
| Plugin graph | 1,001 nodes prepared in 3.3181 ms; common loader/init once | Deduplication demonstrated |
| Plugin dispatch | 5.4 µs standalone vs 5.5 µs composed | Small measured difference; repeat to characterize noise |
| Named model dispatch | 23.422 µs direct vs 27.892 µs named | Investigate 19.1% difference; not proof of a systematic regression |
| Dependency audit | 8 findings: 1 critical, 4 high, 3 moderate | Unresolved security gate; package paths and exploitability unknown |

### 3.3 Prism and Trace performance concerns

All numbers below are from the same v1.13.0 Codespaces report. They are synthetic medians, not end-to-end network latency.

| Prism workload | Eager | Prism | Finding |
| --- | ---: | ---: | --- |
| Unmatched, cold cache | 68.292 µs | 1.024 µs | 10,000 → 0 simulated metadata requests |
| Ping, cold cache | 134.255 µs | 46.081 µs | 10,000 → 0 simulated metadata requests |
| Members, cold cache | 122.219 µs | 182.961 µs | 49.7% higher latency; both request metadata |
| Unmatched, warm cache | 37.043 µs | 0.552 µs | Strong avoidance of unnecessary context work |
| Ping, warm cache | 94.398 µs | 42.458 µs | 55.0% lower latency |
| Members, warm cache | 107.750 µs | 136.211 µs | 26.4% higher latency |

| Trace mode | Plain | Structured |
| --- | ---: | ---: |
| Disabled | 8.752 µs | 25.355 µs |
| 1% sampling | 19.200 µs | 25.943 µs |
| Full tracing | 53.673 µs | 80.453 µs |

The plain sampled result (+119.4%) is a profiling priority. The structured sampled overhead was only +2.3%, so benchmark ordering, JIT/GC behavior and implementation overhead need to be separated experimentally. Full tracing remains deliberately opt-in.

### 3.4 Scheduler candidate evidence

Synthetic Node v22.16.0, mocked transport dependencies: a 512-message burst with limit 8 and queue 128 admitted 136, rejected 376, reached peak concurrency 8 and ended with zero active/queued executions. Sequential matched-message latency was 13.999 µs unscheduled versus 21.643 µs scheduled (+54.6%). This demonstrates admission behavior, not production throughput or a real-dependency performance result. Keep scheduling opt-in and remeasure locally.

---

## 4. Complete release roadmap

| Version | Milestone | Status | Primary deliverable |
| --- | --- | --- | --- |
| 1.0.0 | Origin | Historical | Initial command framework |
| 1.0.1 | Foundation | Delivered | Runtime and correctness fixes |
| 1.1.0 | Router | Delivered | Indexed routing |
| 1.2.0 | Execution | Delivered | Modular execution engine |
| 1.3.0 | Schema | Delivered | Immutable typed validation |
| 1.4.0 | Inference | Delivered | Advanced typed command context |
| 1.5.0 | Lifecycle | Delivered | Guards, authorization, controls, quotas |
| 1.6.0 | Scope | Delivered | Scoped inheritance and command groups |
| 1.7.0 | Macro | Delivered | Typed declarative macro expansion |
| 1.8.0 | Plugin | Delivered | Generic app and plugin lifecycle |
| 1.9.0 | Model | Delivered | Named models and structured schemas |
| 1.10.0 | Parser | Delivered | Advanced command grammar |
| 1.11.0 | Compiler | Delivered | Reusable specialized plans |
| 1.12.0 | Prism | Delivered | Context inference and lazy hydration |
| 1.13.0 | Trace | Stable archive supplied | Observability and profiling |
| 1.14.0 | Scheduler | Delivered | Bounded concurrency and cancellation |
| 1.15.0 | Conversation | Tagged; correction delivered in 1.15.1 | Typed events, collectors and persistent workflows |
| 1.15.1 | Conversation correction | Stable archive supplied (patch, not a new feature milestone) | Regression tests and release metadata |
| 1.16.0 | Manifest | Stable archive supplied | Introspection, CLI, help, scaffolding |
| 1.17.0 | Transport boundary | Stable baseline | Portable runtime, initial normalized contract and native compatibility |
| 1.17.1 | Core Independence | Candidate | Yabai-owned core types and portable declaration closure |
| 1.17.2 | Adapter Contract | Planned | Complete WhatsApp-specific message, media, group, response and capability contracts |
| 1.17.3 | Adapter SDK | Planned | Complete Baileys adapter extraction, testing adapter, package and conformance gates |
| 1.18.0 | Refinement | Proposed | Security, performance, reliability hardening |
| 2.0.0 | YabaiJS | Target | Stable application framework |

```mermaid
flowchart TD
    A[Foundation and type system: 1.0.0–1.4.0] --> B[Composition: 1.5.0–1.8.0]
    B --> C[Models and parser: 1.9.0–1.10.0]
    C --> D[Compiler and Prism: 1.11.0–1.12.0]
    D --> E[Trace: 1.13.0]
    E --> F[Scheduler: 1.14.0]
    F --> G[Conversation: 1.15.x]
    G --> H[Manifest: 1.16.0]
    H --> I[Transport: 1.17.0]
    I --> J[Refinement: 1.18.0 proposed]
    J --> K[YabaiJS 2.0.0]
    S[Continuous security and correctness review] -.-> F
    S -.-> G
    S -.-> H
    S -.-> I
    S -.-> J
```

Dependencies between releases represent the intended development order. Security fixes, regression fixes and preparatory transport seams can be implemented earlier. Split milestones into smaller candidates if the acceptance gates cannot be met safely.

---

## 5. Delivered milestones

The following describes the established architecture, not a fresh verification of each historical tag.

| Release | Established capabilities | Important invariants and remaining boundaries |
| --- | --- | --- |
| 1.0.1 | Flag handling, scope enforcement, before-action cancellation, subcommands, reconnect/auth lifecycle fixes | Prevent stale sockets; stop on invalid or cancelled execution |
| 1.1.0 | Indexed name/alias/prefix routing, regex and custom-handler fallback, registry replacement | Indexed dispatch agrees with full-scan reference; mutable routes invalidate indexes |
| 1.2.0 | Split matching, metadata, context, validation and execution modules | Retain execution order, context isolation and redirect semantics |
| 1.3.0 | Immutable `t` schemas; required/optional/default; scalar parsing; refinements; contextual users | Validate defaults, reject precision loss, preserve structured errors |
| 1.4.0 | Typed state/decorators, derive/resolve, scoped subcommands, typed composition and redirects | No reserved-key collision; portable emitted declarations |
| 1.5.0 | Early guards, resolved authorization, explicit stop/skip, normalized outcomes, finalizers, cooldown/rate limits | Only true authorizes; inherited policies cannot be bypassed; quotas are atomic and process-local |
| 1.6.0 | Local/scoped/global lifecycle visibility, groups, mounted context inheritance | Separate scope from visibility; seal exported declarations; ancestor early policies remain enforced |
| 1.7.0 | Synchronous typed macro factories, transactional dependency expansion, conflict/cycle/size bounds | Zero per-message expansion; no partial commit on failure |
| 1.8.0 | Generic `Yabai` and `YabaiPlugin`, typed commands, sync/async plugin sources, dependency ordering, rollback | Init once per app, reverse cleanup, drain admitted work, no standalone/managed policy bypass |
| 1.9.0 | Named models, arrays/objects/tuples/records/unions/intersections, transforms, async validation, Standard Schema bridge | Distinguish input/output types; reject unsafe keys; external validator callbacks remain trusted code |
| 1.10.0 | Quotes, escapes, JSON tokens, variadic/rest, aliases, named arguments, flags and parsing policy | Literal redirects cannot become flags; bounded lexing; rest is decoded text, not exact whitespace |
| 1.11.0 | Opt-in closure compiler, plan introspection, revision invalidation, prepared parser, local action wrappers | Dynamic engine remains reference; no generated JavaScript yet; wrappers cannot repeat `next()` |
| 1.12.0 | Opt-in Prism, lightweight routing envelope, basic/full hydration, explicit requirements, callback analysis | Conservative inference; unknown/lifecycle-dependent code gets full context; fail closed on missing metadata |
| 1.13.0 | Opt-in Trace, nested spans, correlation, sampling, metadata-only events, observer bounds | Observer failures isolated; no private message content in default events; no native OTel adapter yet |
| 1.14.0 candidate | Application and command scheduling, global/chat/sender capacity, atomic admission, FIFO, timeout signal, shutdown | Timeout starts at admission; slots held through settlement/finalizers; rejected work does not consume rate quota |

---

## 6. Immediate release gates

**Current gate: verify v1.17.1 Core Independence candidate against the supplied v1.17.0 archive.**

- [ ] Apply the patch to the exact baseline (archive revision `ace145fc9dcc87f3f910f10e98cbeba060e3122d`).
- [ ] Run clean install, build, types, declarations, `npm run test:core` and `npm test` with real dependencies; expect 239 tests on a Node version providing `node:sqlite`.
- [ ] Run `npm run benchmark:transport`, `npm run test:transport-package`, `npm run test:scaffold`, package dry-run and fresh audits.
- [ ] Verify legacy native transport on a controlled test account; no live integration result is claimed.
- [ ] Commit, push, merge, tag and export the core independence release only after local checks pass. Keep remaining Transport gates open; do not advertise complete transport independence.

Current Scheduler boundaries that Conversation must respect: matched commands only; routing and hydration precede admission; no separate queue deadline; no forced cancellation; no automatic retries; no distributed quotas; no atomic state API; direct socket side effects are not reversible. Nested commands obtain separate slots and fail fast when capacity is unavailable. A waiting conversation must not depend on another scheduled command to receive its reply.

---

## 7. v1.15.0 — Conversation

**Goal:** move beyond one-message commands to typed events and stateful, multi-message applications.

**Historical implementation baseline:** `v1.14.0`. **Original branch:** `develop/1.15.0`. Current corrective branch: `develop/1.15.1`. Core live and persistent workflow implementations are present; interactive sending remains deferred.

### 7.1 Work packages

| ID | Priority | Work package | Deliverable |
| --- | --- | --- | --- |
| C-01 | P0 | Event normalization | Typed normalized message, reaction and group-participant events; explicit mapping of transport capabilities |
| C-02 | P0 | Session registry | Per-app sessions keyed by canonical chat + sender identity; bounded count and cleanup |
| C-03 | P0 | Message collectors | One-shot waiters with filters, bounded lifetime, cancellation, deterministic delivery and removal |
| C-04 | P0 | Conversation API | `ask`, `waitFor`, `cancel` and explicit session state; reuse schema engine and infer response output |
| C-05 | P0 | Scheduler integration | Route replies to collectors before command admission; prevent dependency deadlocks and preserve ownership |
| C-06 | P0 | Lifecycle and authorization | Integrate AbortSignal, shutdown cleanup, session conflict policy and permission rechecks for protected transitions |
| C-07 | P1 | Stateful persistence | Storage interface and in-memory implementation; versioned serializable state-machine sessions |
| C-08 | P1 | Interactive responses | Normalize supported button/list/reaction selections; explicit unsupported capability behavior |
| C-09 | P1 | Trace diagnostics | Session/collector counters and metadata-only event spans; no raw responses or JIDs in trace |
| C-10 | P1 | Examples and docs | Registration, confirmation and cancellation flows; migration and resource limitations |

P0 = required foundation and release gate; P1 = planned capability, may be split into follow-up work with explicit approval and documentation; P2 = optional exploration. Security and correctness issues override ordinary priorities.

### 7.2 Proposed developer experience

```ts
const registration = new YabaiPlugin({ name: 'registration' })
    .command('register', seed => seed
        .action(async ({ conversation }) => {
            const name = await conversation.ask(
                'What is your name?',
                t.string().min(3).required()
            )
            const age = await conversation.ask(
                'How old are you?',
                t.int().min(1).required()
            )
            return `Welcome, ${name}!`
        })
    )
```

Proposed typed events (final naming TBD; do not conflate existing EventEmitter hooks with new typed event declarations):

```ts
app.on('reaction', reactionHandler)
app.on('group.join', memberJoinedHandler)
app.on('group.leave', memberLeftHandler)
```

### 7.3 Critical design decisions

- **Ingress ordering:** normalized envelope → eligible collector/session routing → ordinary command routing (according to an explicit consume/pass-through policy). Collectors must work for unmatched messages under Prism and must not wait for command scheduler slots.
- **Session ownership:** isolate by app, chat and canonical sender. In a group, another user's answer must not complete someone else's session. Treat missing identity as a failure, not a shared anonymous key.
- **Registration race:** install a waiter before sending its prompt; clean it up if sending fails. Define behavior for duplicate deliveries, messages before prompt completion and simultaneous replies. Never consume one response twice unintentionally.
- **Cancellation:** collector timeout, command AbortSignal and application shutdown all remove pending waiters. Invalid responses do not run subsequent steps. Define retry and cancellation command precedence.
- **Scheduler:** do not release a slot while arbitrary action code continues running. Initially, an awaited conversation may retain its slot; ensure reply delivery and cancellation are independent of that pool. Bound concurrent sessions and document starvation risk. A resumable state-machine design may later release slots only at explicit safe suspension points.
- **Persistence:** arbitrary JavaScript continuations cannot be serialized. In-memory `ask()` flows are ephemeral; restart-resumable workflows must use explicit state and transition identifiers. Persistent storage requires atomic transitions, versioning, expiry and idempotency semantics.
- **Authorization:** a session is not a permanent permission grant. Recheck policies for protected transitions and side effects where group roles or application permissions may change during a conversation.

### 7.4 Acceptance criteria

- [ ] Typed events and schema-inferred answers pass positive/negative TypeScript tests and portable declaration emission.
- [ ] Concurrent sessions for different users/chats are isolated; conflicts for one session key are deterministic.
- [ ] Unmatched replies reach collectors with Prism on; limit-one scheduler test completes without deadlock.
- [ ] Invalid responses, duplicate deliveries, prompt failure, timeout and explicit cancellation settle correctly and remove all timers/waiters.
- [ ] Shutdown cancels or otherwise resolves pending session waits before waiting for handler settlement; no resource teardown race.
- [ ] Protected transitions fail closed and cannot be reached through foreign sessions.
- [ ] Dynamic and compiled engines agree on tested conversation/command outcomes.
- [ ] If persistence ships, restart recovery and atomic transition tests pass; otherwise explicitly document in-memory-only scope.
- [ ] Add session/collector benchmarks, bounded-memory stress tests and an end-to-end registration example.

**Exit artifact:** v1.15.0 candidate ZIP + patch, updated roadmap, `docs/CONVERSATION.md` (or equivalent), tests, benchmarks and migration notes.

---

## 8. v1.16.0 — Manifest

**Goal:** make Yabai inspectable, discoverable and easy to adopt.

**Baseline:** maintainer-verified v1.15.1. **Branch:** `develop/1.16.0`.

**Candidate delivered:** M-01–M-05 core source implementations; CLI benchmark measures introspection, doctor is informational, and initializer publication is pending. See [MANIFEST.md](docs/MANIFEST.md) for implemented API, constraints and release gates. M-06 richer dev tooling and M-08 formal exports remain follow-up; M-07 core docs and starter READMEs are present.

### 8.1 Work packages

| ID | Priority | Work package | Deliverable |
| --- | --- | --- | --- |
| M-01 | P0 | Manifest specification | Versioned, deterministic JSON describing routes, aliases, scopes, schemas, policies, plugins and supported capabilities |
| M-02 | P0 | Safe introspection | Read declaration metadata and prepared plans without serializing functions, credentials, state or user data |
| M-03 | P0 | Help generation | Generate command help and usage from grammar, argument descriptions, aliases and safe policy metadata |
| M-04 | P0 | CLI | `inspect`, `manifest`, `doctor`, `benchmark` with documented exit codes and machine-readable mode |
| M-05 | P0 | Scaffolding | `npm create yabai@latest` target, minimal/standard/modular/monorepo templates |
| M-06 | P1 | Development workflow | Watch/reload diagnostics, declaration checks, config validation and optional managed reload design |
| M-07 | P1 | Documentation | Getting started, API reference, migration, examples and deployment guides |
| M-08 | P1 | Package quality | Package exports, type declarations, clean install and pack smoke tests |

### 8.2 Proposed CLI and manifest

```sh
npm create yabai@latest
npx yabai inspect
npx yabai manifest --output manifest.json
npx yabai doctor
npx yabai benchmark
```

The `npm create` workflow requires publishing the corresponding initializer package (planned, not currently asserted available).

Example manifest shape (proposed):

```json
{
  "manifestVersion": 1,
  "frameworkVersion": "1.16.0",
  "commands": [
    {
      "name": "search",
      "scope": "all",
      "arguments": [{ "name": "query", "type": "string", "required": true }],
      "options": [{ "name": "limit", "type": "integer", "required": false }],
      "contextRequirement": "groupMetadata"
    }
  ]
}
```

### 8.3 Acceptance criteria

- [ ] Identical declarations yield equivalent deterministic manifests; manifest format has a version and compatibility tests.
- [ ] Introspection excludes secrets, raw errors, executable callbacks and runtime state. Static names/descriptions are treated as developer-supplied data.
- [ ] Help generation accounts for visibility: avoid presenting restricted commands as universally accessible. Never use help filtering as authorization.
- [ ] CLI does not connect to WhatsApp by default. Loading app code may execute trusted user modules; document this and provide safe static/manifest-based inspection where feasible.
- [ ] Each template installs, builds and passes a smoke test from a fresh directory. No credentials are included; generated `.gitignore` covers storage/auth files.
- [ ] Package-name availability and publishing permissions verified before announcing public commands.
- [ ] Developer tooling reports unsupported configuration and missing adapter capabilities clearly.

**Exit artifact:** v1.16.0 framework release, versioned manifest spec, CLI and initializer artifacts (where publication is authorized), working templates and documentation.

---

## 9. v1.17.0 — Transport

**Goal:** remove Baileys-specific dependencies and types from the core application framework without sacrificing typed context or security guarantees.

**Baseline:** tagged v1.17.5 Native media and message operations. **Current branch:** `develop/1.17.6`.

**Previous checkpoint (v1.17.1):** T-01 inventory complete; T-02 normalized text/reaction/group contracts implemented (media/interactive/cancellation incomplete); T-03 portable runtime and owned declaration graph achieved in isolated checks, remaining internal compatibility wire migration pending; T-04 native entry preserved but not yet rewritten over the neutral contract or live-tested; T-05 fake adapter conformance and no-Baileys runtime tests implemented; T-08 export subpaths and fresh-package smoke gate implemented, full independent consumer type/install gate open; T-10 migration and capability docs added. T-09 remains open; T-06 and T-07 are future alternative WhatsApp adapter work after v2.0.0. The original acceptance criteria below intentionally remain unchecked where full evidence is missing.

**v1.17.2 candidate:** added normalized media and quoted messages, button/list ingress and sends, mutations and forwarding. Legacy media conversion is optional and lazy. See [the adapter contract](docs/TRANSPORT.md). The v1.17.3 branch adds an independently installable memory adapter and reusable conformance checks. Native adapter extraction and controlled WhatsApp verification remain open.

**v1.17.4 checkpoint:** opt-in Baileys transport moves text, incoming reactions and group operations through the normalized bridge. The legacy native entry is unchanged. v1.17.5 adds ordinary media transfers, edits, deletes, reactions, pins and forwarding through the same contract. v1.17.6 adds a separate Baileys adapter package and verifies its independence using an installed tarball. Controlled live integration remains open.

### 9.1 Work packages

| ID | Priority | Work package | Deliverable |
| --- | --- | --- | --- |
| T-01 | P0 | Boundary inventory | Audit transport imports in message, context, schemas, group metadata, auth, responses and tests |
| T-02 | P0 | Neutral contracts | Message envelopes, canonical identities, group snapshots, replies/media, lifecycle, error and capability contracts |
| T-03 | P0 | Core extraction | Core package imports no Baileys runtime or types; move adapter-specific logic out of public neutral types |
| T-04 | P0 | Baileys adapter | Preserve supported existing behavior through a compatibility migration and real integration tests |
| T-05 | P0 | Conformance harness | Fake adapter, deterministic failure injection, contract suite shared by adapters |
| T-06 | Post-v2 | wwebjs adapter | Prototype, then validated support with documented browser/session dependencies and capability differences |
| T-07 | Post-v2 | Whatsmeow adapter | Go bridge design and prototype with versioned IPC/RPC contract, cancellation, process lifetime and auth isolation |
| T-08 | P0 | Package boundaries | Explicit imports, optional adapters, independent installation and type declaration verification |
| T-09 | P1 | Media integrations | Move deprecated/optional media conversion dependencies behind dedicated capability or integration package |
| T-10 | P0 | Migration/docs | Upgrade path from `new Yabai({ auth })`, compatibility behavior and adapter support matrix |

### 9.2 Proposed adapter contract

```ts
// Conceptual only: the final contract must follow capability and conformance design.
interface TransportAdapter {
    readonly capabilities: TransportCapabilities
    start(): Promise<void>
    stop(): Promise<void>
    subscribe(listener: (event: TransportEvent) => void): () => void
    send(request: SendRequest, signal?: AbortSignal): Promise<SendReceipt>
}
```

Group metadata, group administration, media and interactive capabilities should be separate optional contracts rather than fake universal methods. Unsupported capabilities fail explicitly. Identity normalization is adapter-owned, with documented alias mapping; unavailable administrator status must not silently grant permissions.

### 9.3 Proposed package layout

```text
yabai/
  packages/
    core/
    schema/
    compiler/
    adapter/                  # Transport contracts and conformance helpers
    adapter-baileys/
    adapter-wwebjs/            # Planned alternative
    adapter-whatsmeow/         # Planned Go bridge client
    plugin-trace/
    plugin-conversation/
    cli/
    create-yabai/              # Planned initializer package
    yabai/                    # Public convenience entry point
  tests/
    conformance/
    integration/
  benchmarks/
  examples/
  docs/
```

This is a logical package proposal, not a requirement to publish every internal module independently. Prefer cohesive packages and avoid versioning overhead unless extraction provides real value. Select workspace tooling and package scopes after checking repository and publishing constraints.

### 9.4 Acceptance criteria

- [ ] Core package compiles and runs with a fake adapter without installing Baileys or other WhatsApp implementations.
- [ ] Emitted core declarations contain no transitive transport-specific type imports.
- [ ] Baileys adapter passes conformance and controlled live integration: authentication, send/receive, metadata/roles, reconnect, logout and graceful stop.
- [ ] An independent in-memory adapter demonstrates the boundary; alternative real WhatsApp adapters can follow v2.0.0 and require their own conformance and integration tests.
- [ ] Unsupported operations are explicitly documented and fail predictably; Whatsmeow protocol design is a future adapter task.
- [ ] Event ordering, duplicates, disconnect errors and capability differences are explicitly tested and documented.
- [ ] No authorization or context regression from converting transport identities. Existing neutral services can be reused unchanged.
- [ ] Fresh consumer installs bring in only selected adapter and optional integrations.

**Revised sequence:** 1.17.0 Transport boundary (stable), 1.17.1 Core Independence (tagged), 1.17.2 Adapter Contract (tagged), 1.17.3 Adapter SDK. The core retains WhatsApp-specific identity and chat semantics; only individual library dependencies are abstracted. Prior work-package proposals for alternative libraries are post-v2 directions, not release prerequisites.

**Exit artifact:** Baileys-independent core and complete WhatsApp adapter contract, Baileys integration, memory adapter, conformance harness, package/consumer verification, compatibility guide and capability matrix. Do not claim production support for alternative libraries until independently verified.

---

## 10. v1.18.0 — Refinement

**Status:** proposed dedicated hardening milestone, already listed in the v1.14.0 candidate roadmap. Security fixes and release-blocking defects must be addressed as soon as discovered; this release is not a reason to delay them.

**Goal:** stabilize performance, correctness, security and operational quality before freezing the v2 public API.

**Baseline:** tagged v1.18.0 Scheduler Queue Deadlines. **Branch:** `develop/1.18.1`.

**Checkpoint:** R-05 now includes independently bounded queue wait deadlines. v1.18.1 adds a pre-routing ingress limit and normalized batch size guard. Transport-side buffering and the remaining Refinement work are still open.

### 10.1 Work packages

| ID | Priority | Work package | Deliverable / acceptance |
| --- | --- | --- | --- |
| R-01 | P0 | Trace profiling | Measure unsampled fast path, AsyncLocalStorage, promise/span allocation and observer overhead; improve or document measured limits |
| R-02 | P0 | Prism hydration | Direct full-context path where safe, shared fields, granular hydration exploration; preserve all guard/schema/redirect requirements |
| R-03 | P1 | Compiler and schemas | Profile plan validation, named-model equivalence, parser/schema preparation and allocation; retain dynamic differential tests |
| R-04 | P0 | Scheduler optimization | Measure unscheduled vs scheduled paths, queue behavior under contention, retained resources and cancellation latency |
| R-05 | P0 | Deferred scheduling features | Separate queue-wait deadlines, ingress backpressure and safe cancellation/shutdown contracts |
| R-06 | P1 | Retries and idempotency | Explicit bounded retries for declared retryable operations only; backoff and deduplication contracts |
| R-07 | P1 | Shared-state consistency | Atomic update/transaction helpers and pluggable rate-limit storage; document process-local vs distributed guarantees |
| R-08 | P0 | Dependency security | Audit production/dev separately; resolve critical/high exploitable issues, remove deprecated packages where feasible, record exceptions |
| R-09 | P0 | Type-system health | Measure inference depth, checker time and declarations; eliminate portability regressions and pathological generic recursion |
| R-10 | P0 | Stress and soak | Long-running mixed traffic, large queues/session sets, reconnects, plugin failures, leaks, GC and event-loop delay |
| R-11 | P0 | Integration quality | Real dependency installation matrix, transport conformance/live tests, clean package installs |
| R-12 | P1 | Operational maturity | Structured logging/redaction, optional OpenTelemetry integration, exporter shutdown/flush and managed reload design |
| R-13 | P0 | API stabilization | Deprecation/migration review, dependency and package boundaries, documentation completeness, release checklist |

### 10.2 Proposed performance objectives

These are investigation targets, not guarantees or hard thresholds until reproducible reference baselines are established on the same runtime and hardware.

| Metric | Proposed objective |
| --- | --- |
| Trace disabled overhead | <3% against equivalent no-instrumentation baseline |
| Trace at 1% sampling | <5% overhead |
| Trace at 10% sampling | <20% overhead |
| Trace full sampling | <100% overhead where practical |
| Prism full-context overhead | Aim for near parity with eager hydration; provisional target within 10% in warm-cache benchmark |
| Prism unnecessary requests | Preserve zero simulated requests for eligible unmatched/basic workloads |
| Named model vs direct schema | Establish equivalent execution paths; investigate repeatable >5% median differences |
| Router | Preserve candidate selection semantics and scaling under mixed workloads |
| Compiler | Preserve zero avoidable recompilation on unchanged plans; no security or lifecycle divergence |
| Scheduler | Strict capacity bounds first; reduce fixed overhead and demonstrate bounded memory under contention |

No optimization may sacrifice authorization, cancellation semantics, validation, cleanup or observability correctness. If an objective proves impractical, publish the measured trade-off and decide whether to keep the feature opt-in.

### 10.3 Acceptance criteria

- [ ] Profiling results and before/after benchmarks use pinned versions, comparable workloads and repeated, counterbalanced runs.
- [ ] Long-running workloads demonstrate stable retained memory and bounded queues, sessions, rate buckets and trace observers under documented limits.
- [ ] No unresolved exploitable critical/high production vulnerabilities; any accepted exceptions require explicit documented review, mitigation, owner and revisit trigger.
- [ ] Full installed-dependency test matrix passes for supported Node versions and compiler version(s).
- [ ] Each production-supported adapter passes conformance and controlled real integration tests.
- [ ] Deferred Scheduler/Conversation limitations are either resolved or consciously scoped out of v2.0 with documented behavior. No vague promises of distributed safety.
- [ ] Public API, types, migration and package interfaces reviewed for v2.0 freeze.

---

## 11. v2.0.0 — YabaiJS

**Goal:** first stable release of the complete application framework. Not simply the next feature release.

**Baseline:** verified hardening release (planned v1.18.0). **Branch:** `develop/2.0.0`.

### 11.1 Release work

- Freeze supported public API, package exports, manifest versions, adapter contracts and compatibility guarantees.
- Build release candidates (`2.0.0-rc.N` if needed) and validate migration from the latest v1.x release.
- Validate real applications: minimal bot, feature-first modular bot, and a larger multi-module application using policies, persistence, scheduling, conversations and observability.
- Publish the documentation suite, starter templates, benchmarks, compatibility matrix and migration guide.
- Verify package installation from clean environments; publish only artifacts and versions that actually passed release gates.
- Define support policy, security reporting and post-release patch/minor/major practices.

### 11.2 Stable release checklist

- [ ] Clean installed-dependency build and type/declaration tests; no suppressed failures to hide portability issues.
- [ ] All regression, integration, conformance, concurrency, soak and security gates pass.
- [ ] No known authorization bypass or unbounded default queue/collector/telemetry resource growth.
- [ ] Dynamic/compiled differential behavior holds across all supported scenarios; optimized defaults enabled only when justified by correctness and measured performance.
- [ ] Stable core is transport-neutral; supported adapters have evidence and capability matrices.
- [ ] Runtime input validation, lifecycle and error outcomes documented; cancellation and retry guarantees accurately scoped.
- [ ] Security findings triaged; no unresolved exploitable critical/high production dependency issue.
- [ ] Tested upgrade instructions and reproducible source/pack artifacts; clean consumer installation and type inference.
- [ ] Complete reference documentation and runnable examples.
- [ ] Release notes, tags and versioned archives verified; package publication performed only with maintainer authorization.

---
## 12. Target architecture and API

### 12.1 Declaration and runtime boundaries

```mermaid
flowchart TD
    D[Typed application and command declarations] --> P[Plugin dependency resolution and composition]
    P --> N[Normalized declarations: scope, models, macros, policies]
    N --> C[Closure compiler and revision cache]
    N --> I[Indexed route table]
    T[Transport adapter] --> E[Normalized message or event envelope]
    E --> V[Conversation and event routing]
    V --> I
    I --> X[Prism context requirements and hydration]
    X --> S[Scheduler admission]
    S --> R[Compiled or dynamic executor]
    C --> R
    R --> O[Response processing and transport capabilities]
    O --> T
    R --> F[Finalization and resource release]
    Z[Trace: sampled metadata-only spans] -.-> V
    Z -.-> I
    Z -.-> X
    Z -.-> S
    Z -.-> R
    Z -.-> O
```

This diagram depicts the intended architecture after the remaining milestones. Conversation routing and the transport-neutral boundary are planned; v1.14.0 schedules matched commands after context preparation. A future ingress limiter is separate from command admission.

### 12.2 Responsibility boundaries

| Subsystem | Owns | Does not own |
| --- | --- | --- |
| Application / plugins | Composition, shared resources, initialization and shutdown | Message-specific permission decisions |
| Router | Candidate selection, prefixes, names, aliases, regex fallback | Parsing all unrelated commands |
| Parser | Tokenization, flags, positional binding, syntax diagnostics | Schema validity or business logic |
| Schema/model engine | Input validation, coercion, defaults, transforms and inferred output | Route selection |
| Prism | Safe context dependency analysis and hydration | Granting permissions |
| Scheduler | Admission, capacity, waiting, abort deadlines and slot release | Forced termination or retries of arbitrary side effects |
| Compiler | Cached executable declaration-dependent plans | Caching user-specific decisions or results |
| Executor | Lifecycle ordering, authorization, action, response, cleanup | Transport-specific internals |
| Conversation | Session ownership, collectors, state transitions | Serializing arbitrary suspended JavaScript |
| Trace | Metadata-only timing and outcome diagnostics | Controlling application authorization or keeping unbounded histories |
| Adapter | Normalize transport events and expose actual capabilities | Framework-level command policy |
| Manifest / CLI | Declaration introspection and tooling | Connecting to live accounts by default |

### 12.3 Proposed v2.0 developer experience

```ts
// Illustrative target API. Adapter import and constructor are planned.
import { Yabai, t, stop } from 'yabai'
import { BaileysAdapter } from '@yabai/adapter-baileys'

import { auth } from './config/auth.js'
import { database } from './plugins/database.js'
import { moderation } from './modules/moderation/index.js'
import { registration } from './modules/registration/index.js'

const app = new Yabai({ adapter: new BaileysAdapter({ auth }) })
    .use(database)
    .use(moderation)
    .use(registration)
    .usePrefix('!')
    .scheduler({ limit: 32, maxQueue: 256, shutdown: 'cancel' })
    .state('requests', 0)
    .model({
        query: t.string().trim().min(1).required(),
        limit: t.int().min(1).max(100).default(10)
    })
    .macro({
        adminOnly: (enabled: boolean) => ({
            guard: ({ sender }) =>
                !enabled || sender.isAdmin() || stop('Admin required')
        })
    })
    .command('ping', seed => seed.action('pong'))
    .command('search', seed => seed
        .arguments({ query: 'query' })
        .options({ limit: 'limit' })
        .timeout(10_000)
        .action(({ args, options }) =>
            `Searching ${args.query}, limit: ${options.limit}`))
    .compile()
    .prism()
    .trace(trace => trace.onSlowCommand(100, event => {
        console.warn(event.name, event.duration)
    }), { sampleRate: 0.01 })

await app.run()
```

Exact APIs for neutral identity/permission checks, adapter construction, event registration and conversations will be finalized during their milestones. Existing v1.14.0 apps use the current auth/transport constructor. The goal is to retain ergonomic composition while replacing direct transport coupling.

---

## 13. Application development architecture

Recommend **feature-first Modular Composition Architecture**. A small bot may use one file; scale into modules when needed. The framework should never require an enterprise folder structure for a simple application.

```text
my-bot/
  src/
    index.ts                  # Boot, signal handling and stop
    app.ts                    # Explicit application composition root
    config/                   # Environment validation and configuration
    plugins/                  # Infrastructure and cross-cutting policies
      database.ts
      authentication.ts
      scheduling.ts
      observability.ts
    modules/
      economy/
        index.ts              # Public feature plugin
        model.ts              # Input/output models
        service.ts            # Transport-independent business operations
        repository.ts         # Persistence adapter
        policy.ts             # Authorization and limits
        commands/
          balance.ts
          transfer.ts
      moderation/
        index.ts
        policy.ts
        commands/
      registration/
        index.ts
        service.ts
        conversation.ts       # Future conversation workflow
    events/                   # Typed application event subscriptions
    shared/                   # Truly shared helpers and contracts
  tests/
    unit/
    integration/
  storage/                    # Runtime state; ignored by Git
  .env.example
  .gitignore
  package.json
  tsconfig.json
```

### 13.1 Dependency direction

`index.ts → app.ts → feature plugins → commands / events → services → repositories / external contracts`

- Keep framework-independent business logic in services; command actions should mainly bind validated input, call services and format results.
- Declare plugin dependencies explicitly. Do not import the application root back into feature modules.
- Keep state and resource initialization inside application/plugin lifecycle. Avoid accidental cross-application singleton sharing.
- Use named models for shared grammar and schema contracts. Use macros for reusable policy bundles, not hidden business side effects.
- Keep credentials and session storage out of source control, generated manifests and telemetry.

### 13.2 Official templates (planned in v1.16.0)

| Template | Audience | Contents |
| --- | --- | --- |
| Minimal | Learning and small bots | One entry point, ping, auth example |
| Standard | Ordinary production-oriented bot | Config, application root, plugins, tests |
| Modular | Multi-feature application | Feature plugins, services, repositories, policies, tests |
| Monorepo | Multiple apps/shared packages | Workspaces, shared domain modules, adapter and CI examples |

Templates must remain tested projects rather than static snippets. Alternative-adapter variants follow actual adapter support.

---

## 14. Testing and performance strategy

### 14.1 Test pyramid

| Layer | Required coverage |
| --- | --- |
| Unit | Lexer/grammar, schema presence and errors, identity normalization, policy math, cache invalidation, collector state transitions |
| Type-level | Positive inference, negative misuse, scope narrowing, macro/model composition, portability of exported declarations |
| Differential | Router vs full scan; dynamic vs compiled; eager vs Prism observable outcomes; seeded randomized inputs |
| Integration | Installed dependencies, plugin lifecycle, managed/standalone boundaries, scheduler and conversation interaction |
| Conformance | Transport contracts, events, identities, capability failures, reconnects and resource disposal |
| Live transport | Controlled test account with consent; no production credentials in fixtures; explicit opt-in |
| Stress and soak | Burst overload, mixed traffic, repeated connect/disconnect, cancellation races, observer saturation, session expiry and memory recovery |
| Packaging | Clean install, import/exports, declaration consumption, package contents and starter template builds |

Mock tests are useful but insufficient for release promotion. The earlier Prism `.delete()` versus NodeCache `.del()` incident is a regression lesson: dependency doubles must expose the actual dependency contract and reject unsupported operations. Run the real dependency suite before declaring a candidate stable.

### 14.2 Benchmark suite

The v1.14.0 candidate exposes these scripts in `package.json`:

| Script | Workload focus |
| --- | --- |
| `benchmark:router` | Indexed versus full scan and candidate visits |
| `benchmark:lifecycle` | Plain, guarded and structured lifecycle costs |
| `benchmark:scope` | Hierarchical composition and visibility |
| `benchmark:macro` | Declaration cost and runtime expansion count |
| `benchmark:plugin` | Graph preparation, deduplication, composed dispatch |
| `benchmark:schema` | Structured validation and named-model comparison |
| `benchmark:parser` | Simple/structured lexer and binding |
| `benchmark:compiler` | Dynamic vs compiled and recompilation count |
| `benchmark:prism` | Cold/warm cache, metadata requests and context latency |
| `benchmark:trace` | Disabled, sampled and full instrumentation |
| `benchmark:scheduler` | Admission overhead, queue bounds and burst concurrency |

`benchmark:conversation` now exists and covers live session saturation and cleanup. Planned additions: persistent workflow benchmarks, transport conformance performance scenarios, mixed-workload application benchmark, heap/event-loop profiling and type-check performance benchmarks. Exact script names may change.

### 14.3 Benchmark methodology

1. Pin source revision, lockfile, Node version, TypeScript version, hardware/environment and configuration.
2. Compare equivalent behavior and inputs; run with actual dependencies for release measurements. Label synthetic/mock results separately.
3. Warm up both modes, alternate or randomize execution order, repeat rounds, report medians and variability; use independent processes when investigating JIT/GC effects.
4. Report units consistently: latency in µs/ms, throughput per second, memory in bytes, queue/metadata counts as counts. Do not confuse latency reduction with throughput speedup.
5. Measure cold and warm cache paths, mostly-unmatched traffic, metadata-heavy traffic, concurrency bursts, long-running mixed workloads and slow external I/O.
6. Collect p50/p95/p99 latency, heap/retained memory, event-loop delay, CPU cost, queue wait time and failure outcomes where appropriate.
7. Preserve raw results and commands in versioned benchmark notes. Compare performance within the same environment; historical Node 22 mock results are not directly comparable to Node 24 real-dependency results.
8. Investigate repeatable regressions rather than declaring a single noisy result conclusive. Require correctness before throughput optimization.

### 14.4 Continuous integration proposal

- Pull requests: clean install, build, type tests, declaration emission, runtime tests, lint/format checks if adopted, patch/package smoke checks.
- Release candidates: supported runtime matrix, installed-dependency tests, relevant conformance and integration tests, audit review, all benchmark suites.
- Periodic or manually triggered jobs: stress/soak, heap profiling, full performance comparison, controlled live-adapter tests.
- Establish supported Node and compiler versions before v2.0. Node v22.16.0 (candidate mock environment) and v24.22.2 (user report) are observed environments, not yet a declared compatibility matrix.

---

## 15. Security and reliability

### 15.1 Security invariants

- All supported command dispatch and redirect paths enforce message scope, managed ownership, early guards and applicable resolved authorization.
- Do not trust message-supplied sender roles, mutable context overrides, session ownership or user IDs without appropriate normalization/verification.
- Rejected scheduling work does not run business actions or charge rate-limit quotas. Admission is capacity management, not authorization.
- Preserve schema limits and reject unsafe property names, prototype pollution and malformed inputs; avoid unbounded regex or parser work.
- Prism must not turn missing group metadata into permission grants. Conservative fallback and explicit errors are preferable to guessing.
- Treat plugins, callbacks and external schema implementations as trusted application code; Yabai is not an execution sandbox.
- Trace events should exclude message contents, raw exceptions, credentials, JIDs and handler results. Existing logger output requires separate redaction review.
- Scope persistence keys, caches, queues, trace contexts and sessions per application; avoid accidental cross-app resource sharing.
- Cancel and settle work before releasing resources. Never pretend a timed-out JavaScript callback has stopped merely because a timer fired.

### 15.2 Dependency audit procedure

```sh
npm audit
npm audit --omit=dev
npm audit --json > ../yabai-audit.json
npm explain fluent-ffmpeg
```

The reported eight audit findings are not yet mapped to package names or advisory IDs. Determine dependency paths, affected ranges, production reachability, available fixes and compatibility. Test controlled upgrades individually; do not blindly use `npm audit fix --force`. If a safe update is unavailable, document mitigation, replacement plan and risk acceptance. Do not promote a release with an unresolved exploitable critical/high production finding.

### 15.3 Operational checklist

- Use bounded global and per-identity concurrency where workloads need it; also bound ingress/collectors as those facilities mature.
- Pass `ctx.signal` into cancellable I/O. Treat timeouts as cooperative; already-completed side effects cannot be undone.
- Use explicit idempotency keys and transactional persistence for side effects that may be retried. Never automatically retry arbitrary actions by default.
- Protect WhatsApp auth state, environment secrets and database credentials. Define retention/expiry for session data and logs.
- Sample Trace in production; keep synchronous observers lightweight and avoid unbounded exporter queues.
- Document reconnect, failure and shutdown semantics; test with real adapters before promising production behavior.
- Observe the messaging transport's applicable terms, permissions, rate constraints and user consent requirements.

---

## 16. Technical debt and risk register

Priorities: P0 = release/safety gate; P1 = important planned work; P2 = exploratory or optional. Owners below are responsibility areas rather than assigned individuals; the maintainer should assign concrete owners during execution.

| ID | Priority | Risk / debt | Mitigation / exit evidence | Target / owner area |
| --- | --- | --- | --- | --- |
| D-01 | P0 | 8 dependency audit findings, including 1 critical | Advisory-level triage, tested remediation, documented exceptions | Immediate / dependencies |
| D-02 | P0 | Candidate verification relies on mocks and partial compiler checks | Actual `npm ci`, TypeScript build/types/declarations, runtime suite | Every release / verification |
| D-03 | P0 | Conversations can deadlock if replies require occupied scheduler slots | Independent collector ingress, limit-one and shutdown regression tests | 1.15 / runtime |
| D-04 | P0 | Unbounded pre-admission ingress, metadata work or hung callbacks | Explicit ingress bounds, cooperative cancellation, retained slot accounting | 1.15–1.18 / runtime |
| D-05 | P1 | Trace sampled/full overhead | Profile, counterbalance benchmarks, optimize fast path | Continuous; 1.18 / Trace |
| D-06 | P1 | Prism full hydration overhead | Avoid redundant envelope/context work, test granular hydration | 1.18 / Prism |
| D-07 | P1 | Named-model benchmark variability | Equivalent path audit and randomized repeated benchmarks | 1.18 / schema |
| D-08 | P1 | Type recursion / TS2589 and portable declaration risk (previous TS2883) | Simpler named generics, declaration consumer fixtures, type-check budgets | Continuous; 1.18 / types |
| D-09 | P1 | Global plugin namespace and shared object references | Document ownership; consider scoped namespaces and factory-based resources | Before v2 / composition |
| D-10 | P1 | Managed hot reload unavailable | Revision-aware transactional replacement with ownership/drain semantics | 1.16–1.18 / composition |
| D-11 | P1 | Source inference limited; basic context not statically narrowed | Explicit requirements, safe fallback, evaluate capability-aware typing | 1.18 / Prism and types |
| D-12 | P1 | Wrapped schema parser semantics and exact rest whitespace limitations | Document current behavior; design explicit parsing traits if needed | Before v2 / parser |
| D-13 | P1 | No queue deadlines, retry policy, atomic state helpers or distributed rate store | Implement explicit bounded contracts; keep unsupported guarantees out of docs | 1.18 / scheduler |
| D-14 | P0 | Transport types leak into core/declarations | Neutral contracts, clean no-Baileys build and conformance tests | 1.17 / transport |
| D-15 | P1 | Deprecated media dependency | Audit media usage; replace or isolate optional integration | Immediate review; 1.17–1.18 / transport |
| D-16 | P1 | Trace observers not drained on shutdown; raw logger may expose identifiers/errors | Optional flush contract, bounded export and separate log redaction | 1.18 / Trace |
| D-17 | P0 | Live adapter behavior not verified by synthetic suite | Controlled integration tests and support matrix | 1.17–2.0 / integration |
| D-18 | P1 | Alternative adapter capability mismatch and Go bridge complexity | Prototype conformance, explicit capabilities, versioned IPC and resource tests | 1.17 / transport |
| D-19 | P1 | No formal runtime support matrix or consumer packaging CI | Pin supported versions, test clean installs and declarations | 1.16–2.0 / release |
| D-20 | P2 | Generated validators, generated execution code, advanced static callback analysis | Explore only after profiling and safety review; closures remain default foundation | Post-hardening / compiler |

Revisit this register at the end of every milestone. A new safety issue overrides roadmap order. Keep open debt visible rather than quietly converting it into an asserted implemented feature.

---

## 17. Release workflow and definition of done

### 17.1 Naming and artifacts

| Item | Convention |
| --- | --- |
| Development branch | `develop/X.Y.Z` (no `v` prefix) |
| Tag | `vX.Y.Z` |
| Full source candidate | `yabai-vX.Y.Z-candidate.zip` |
| Incremental release patch | `yabai-vPREVIOUS-to-vNEXT.patch` |
| Candidate correction | `yabai-vX.Y.Z-<fix-name>.patch` plus fixed candidate if useful |
| Stable source archive | `yabai-vX.Y.Z-stable.zip`, exported from verified tag |

Candidate corrections may retain the planned version before the tag exists. Once a stable tag is published, fix forward with a new appropriate version; do not silently replace a published tag.

### 17.2 Reproducible development process

```text
Verified stable archive and tag
  → development branch
  → implementation and focused tests
  → full regression/type/declaration verification
  → benchmarks and security/integration review
  → candidate ZIP + incremental Git patch
  → maintainer verification using actual dependencies
  → commit + push development branch
  → merge main + tag + push
  → export stable source archive
```

Start from the exact supplied previous archive, inspect its code and docs, and record baseline version. Update package and lockfile versions, docs, tests, benchmarks and migration notes. Generate the patch against a clean baseline; verify `git apply --check` and compare the applied Git tree to the candidate archive. Exclude dependencies, build artifacts, auth sessions and unrelated generated files unless explicitly required by the package release.

### 17.3 Example: finalize v1.14.0

Run commands from the repository root. This example assumes the tag has not been published and the patch is outside the repository. Skip branch creation/patch application if already completed; stop on any failed verification.

```sh
git switch main
git switch -c develop/1.14.0 v1.13.0

git apply --check ../yabai-v1.13.0-to-v1.14.0.patch
git apply ../yabai-v1.13.0-to-v1.14.0.patch
```

Verification (run before committing and tagging):

```sh
set -e
npm ci --ignore-scripts
npm run build
npm run test:types
npm run test:declarations
npm test

for suite in router lifecycle scope macro plugin schema parser compiler prism trace scheduler; do
    npm run "benchmark:$suite"
done
```

Review `npm audit` and `npm audit --omit=dev` separately; the audit command may exit nonzero when it reports findings. Resolve release-blocking issues, document any accepted exceptions, and rerun affected tests. Complete any required installed-dependency/live integration checks. `--ignore-scripts` is the established candidate verification workflow; a normal clean consumer install/pack check is also needed for packaging acceptance.

After all gates pass:

```sh
git diff --check
git status --short
git add src tests benchmarks docs README.md package.json package-lock.json
# Review and stage any other intentional new configuration or workspace files.
git diff --cached --stat
git commit -m "feat(scheduler): add bounded admission and cooperative cancellation"
git push -u origin develop/1.14.0

git switch main
git merge --no-ff develop/1.14.0
git tag -a v1.14.0 -m "Yabai v1.14.0 - Scheduler"
git push origin main
git push origin v1.14.0

git archive --format=zip --prefix=yabai-v1.14.0/ \
    --output=../yabai-v1.14.0-stable.zip v1.14.0
unzip -t ../yabai-v1.14.0-stable.zip
git status --short
git log -1 --oneline
git tag --points-at HEAD
```

Adapt version numbers, benchmark list, staged files and commit message for every subsequent milestone. If `main` has advanced independently, resolve the divergence before tagging and reverify the merged tree. These commands are instructions for the maintainer, not evidence that any remote operation has been performed.

### 17.4 Definition of done for every milestone

- [ ] Implementation matches documented scope; planned and deferred work clearly separated.
- [ ] Existing regression suite passes; new positive and negative tests cover changed invariants.
- [ ] Actual dependency installation, build, type assertions and portable declaration emission pass.
- [ ] Differential and integration tests cover relevant security, cancellation and lifecycle paths.
- [ ] Benchmarks are reproducible and measured trade-offs documented; no unsupported performance claims.
- [ ] Security findings triaged and release blockers resolved.
- [ ] Public APIs, breaking changes, migration instructions and limitations documented.
- [ ] Version manifests updated; clean package/import verification performed where relevant.
- [ ] Candidate ZIP and incremental patch verified against the exact baseline.
- [ ] Release response includes commit/push, merge/tag and stable archive commands.
- [ ] Maintainer verifies and tags the merged source; stable archive is generated from that tag, not renamed from the candidate.

---

## 18. Post-2.0 direction

These are optional strategic directions, not committed milestones. Avoid expanding scope before v2.0's core acceptance criteria are satisfied.

- Production-grade additional adapters, including independently validated Whatsmeow bridge support.
- Distributed scheduling and rate-limit backends with explicit consistency guarantees and bounded failure behavior.
- Persistent conversation workflows, resumable state machines and reliable event processing.
- Rich telemetry exporters, official OpenTelemetry integration and operational dashboards.
- Managed hot reload, development inspector and language-service tooling if justified by usage.
- Profile-guided compiler/schema optimization, more precise context capability types and safe optional code generation.
- First-party plugins for persistence, authentication, moderation and common messaging workflows; ecosystem contributions and documentation.

Maintain a stable compatibility policy after v2.0. New features should be additive in minor releases, bug/security fixes in appropriate patch releases, and breaking changes in explicitly planned major releases.

---

## 19. Immediate action checklist

### Now — verify Core Independence

- [ ] Verify v1.17.1 with installed dependencies, all 239 runtime tests, build, type and declaration checks, and `npm run test:core`.
- [ ] Benchmark Transport and run fresh portable package and starter install/build/inspect smoke tests; verify package binaries and audit.
- [ ] Commit, push, merge, tag v1.17.1 and export stable source after the boundary release gates pass. Publish initializer only after verifying package name and permission.
- [ ] Track interactive sending, durable workflow contention, transport-neutral identity and richer CLI diagnostics as follow-up work.

### After the Core Independence checkpoint

- [ ] Complete 1.17.2 Adapter Contract and 1.17.3 Adapter SDK: neutral WhatsApp media/response contract, Baileys adapter migration, memory adapter conformance and independent installs. Alternative real WhatsApp libraries can follow v2.0.0.
- [ ] v1.18.0 Refinement — proposed hardening milestone, with urgent security work handled earlier.
- [ ] v2.0.0 YabaiJS — stable public API and verified application framework.

---

## 20. Source of truth and roadmap maintenance

### 20.1 Baseline evidence used for this document

- `yabai-v1.15.0-current.zip` and the maintainer-confirmed existing tag; Codespaces report with 212 tests (210 passing), clean audits and benchmark results. The v1.15.1 correction was tested with mocked transport dependencies and actual SQLite.

- `yabai-v1.14.0-candidate.zip`: `docs/ROADMAP.md`, `docs/SCHEDULER.md`, `package.json`, and the documentation inventory inspected while preparing this plan.
- `yabai-v1.13.0-stable.zip`: latest supplied stable baseline archive; its release status is based on the provided archive and development history, not a fresh remote tag lookup.
- User-provided v1.13.0 Codespaces test report: `Pasted text(1).txt` (175 passing tests, benchmark output and audit summary).
- Prior release discussions and candidate verification reports through v1.14.0, including the v1.7.0 declaration-portability correction, v1.12.0 cache API correction and the proposed v1.18.0 hardening milestone.

This is a consolidation and engineering plan, not a new code release or independent rerun of the test suite. Future work-package priorities, target metrics, package layout, proposed API examples and detailed acceptance criteria are planning recommendations elaborated from the established roadmap; they may be revised with maintainer approval.

### 20.2 Maintenance rules

Keep this master document in the repository, preferably as `docs/ROADMAP.md` if it replaces the existing shorter roadmap, or `docs/MASTER-ROADMAP.md` if both are retained. Update its status table, evidence, risk register, deferred items and immediate checklist after each verified release. Maintain detailed feature contracts in the subsystem documents (`ROUTER.md`, `LIFECYCLE.md`, `PLUGINS.md`, `MODELS.md`, `PARSER.md`, `COMPILER.md`, `PRISM.md`, `TRACE.md`, `SCHEDULER.md`, etc.).

Use stable milestone names, including **Prism**, and record architecture decisions with their rationale. Never overwrite observed benchmark data with a target value. Never mark a mock-only candidate as fully verified stable. Avoid assigning calendar dates or completion percentages based on unmeasured engineering effort.

> Yabai v1.x is where we establish and refine the architecture. Yabai v2.0 is where we stabilize it into a complete, documented and verified application framework.
