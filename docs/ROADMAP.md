# YabaiJS development roadmap

**Vision:** The ElysiaJS equivalent for WhatsApp applications: an ergonomic, high-performance, type-safe application framework, not merely a command handler or transport wrapper.

Pillars:

- Type-safe composition: infer accumulated state, schemas, plugins, macros and lifecycle context through the fluent API.
- Declarative execution: commands declare validation, authorization, context and execution requirements.
- Specialized runtime execution: normalize and compile declarations into reusable execution plans; keep the dynamic executor as a reference implementation.

Prefer explicit composition, bounded caches, minimal dependencies, stable runtime/type correspondence and benchmarks over speculative optimizations. Prioritize architectural quality before v2.0.0 compatibility. The planned API is not a promise that every proposed signature is final.

## Release milestones

| Release | Scope | Acceptance gate |
| --- | --- | --- |
| 1.0.1–1.4.0 | Foundation, indexed routing, modular execution, schema engine, typed command context | Existing runtime/type regression tests; local build |
| 1.5.0 | Lifecycle and authorization | Strict guards, controls, outcomes, inherited quotas, redirect bounds; no bypass in supported dispatch paths |
| 1.6.0 | Scoped lifecycle propagation and command groups | Separate message scope and visibility; explicit inheritance and conflicts; nested/redirect/reload tests |
| 1.7.0 | Typed macro expansion | Typed input and inferred context; recursive expansion bounds; no hot-path expansion |
| 1.8.0 | Generic application and plugin engine | Sync/async dependencies, deduplication, cycle detection, startup rollback and reverse shutdown; typed composition |
| 1.9.0 | Named models and advanced schemas | Structured collections, input/output types, transforms, async validation, Standard Schema interoperability; precise errors |
| 1.10.0 | Lexer and argument grammar | Quotes, escapes, variadics, rest and repeated flags; source positions; parser/validation separation |
| 1.11.0 | Execution compiler | Closure-based plans, revision tracking and invalidation, specialized paths, wrappers; dynamic/compiled differential tests |
| 1.12.0 | Prism — context dependencies and lazy resolution | Lightweight envelopes, explicit requirements, no unnecessary metadata requests; conservative optional inference |
| 1.13.0 | Trace — structured observability | Structured stage timings and correlation, low disabled overhead, privacy-safe default fields |
| 1.14.0 | Scheduler (tagged) | Bounded queues, concurrency and backpressure, per-chat ordering, cooperative cancellation, graceful shutdown |
| 1.15.0 | [Events and conversations](CONVERSATION.md) (tagged) | Typed messaging events, isolated collectors, persistent workflows, memory and SQLite stores |
| 1.15.1 | Conversation correction (verified baseline) | Align prompt assertion, test identity rejection and hydration failure in both engines, synchronize version metadata |
| 1.16.0 | [Manifest and developer tooling](MANIFEST.md) | Introspection, help generation, CLI, project generator, minimal/standard/modular/monorepo starter templates |
| 1.17.0 | [Transport boundary](TRANSPORT.md) (stable baseline) | Portable runtime and initial normalized WhatsApp adapter |
| 1.17.1 | Core Independence (tagged) | Yabai-owned types, no Baileys declaration imports, core-only and independent consumer type gates |
| 1.17.2 | [Adapter Contract](TRANSPORT.md) (tagged) | Neutral media, quotes, selections and message operations; optional legacy converter; native migration remains in Adapter SDK |
| 1.17.3 | Adapter SDK (tagged) | Memory adapter, conformance and independent package install |
| 1.17.4 | [Normalized Baileys](TRANSPORT.md) (tagged) | Opt-in normalized text and group transport |
| 1.17.5 | Native media and message operations (tagged) | Native media upload/download, mutations and forwarding |
| 1.17.6 | [Standalone Baileys Adapter](TRANSPORT.md) (in development) | Installable native adapter package using the public transport contract; live verification pending |
| 1.18.0 | Refinement: queue deadlines (tagged) | Profile Trace/Prism, dependency audits, stress and real transport integration; [Queue deadlines](SCHEDULER.md#queue-deadlines-v1180) |
| 1.18.1 | Refinement: message ingress (tagged) | [Opt-in pre-routing admission and normalized batch limits](SCHEDULER.md#message-ingress-v1181) |
| 1.18.2 | Connection configuration correction (tagged) | Resolve fluent settings at startup, enforce explicit pairing mode |
| 1.18.3 | [Refinement: message operations](MESSAGE-OPERATIONS.md) (tagged) | Destructurable message I/O, independent cloned receivers, immutable payload inputs; verify Baileys 7.3.0 on live WhatsApp |
| 1.18.4 | [Refinement: connection lifecycle](CONNECTION-LIFECYCLE.md) (candidate) | Single reconnect owner, terminal status handling, serialized credential writes, startup rollback and diagnostics |
| 2.0.0 | Stable application framework | End-to-end typed example applications, full documentation, adapter integrations, compiler equivalence, reproducible releases |

### Native adapter milestones

Yabai consumes only its public TransportAdapter contract. Each native adapter
creates its own client with user-selected auth, translates its SDK's events and
operations, and exposes supported operations through transport capabilities.
There is no shared WhatsApp engine or adapter-name dispatch in core.

| Milestone | Objective |
|---|---|
| alpha.6.2 | Stabilize Zapo group messaging |
| alpha.6.3 | Use official SDK types at the native adapter boundary |
| alpha.7 | Map and implement equivalent messaging operations |
| alpha.8 | Verify shared behavior with cross-adapter conformance tests |
| beta.1 | Stabilize the public transport contract |
| v2.0.0 | Release an independent, production-ready framework |

## Architecture direction

Declaration -> composition (dependencies, visibility, macro/model resolution) -> normalized command IR -> compiler (router, schema, lifecycle, context requirements) -> runtime -> transport adapter. Compile once per unchanged declaration/dependency revision; invalidate on hot reload. Prefer closures initially. Generated JavaScript and handler source analysis may be explored later; neither should become a security or correctness dependency. Use explicit context requirements with safe fallback.

## Application project organization

Recommend feature-first modular composition, with optional infrastructure plugins and independent services. Small bots can stay in one file and add structure as required.

```text
my-bot/
  src/
    index.ts             # start/stop entry point
    app.ts               # explicit application composition
    config/
    plugins/             # database, authentication, logger, cache
    modules/
      economy/
        index.ts         # public feature composition
        model.ts         # schemas
        service.ts       # framework-independent business logic
        repository.ts    # persistence, if needed
        commands/        # thin WhatsApp handlers
      moderation/
        index.ts
        policy.ts
        commands/
    events/
    shared/
  tests/
  storage/               # runtime data, never commit auth sessions
  .env.example
  package.json
  tsconfig.json
```

Dependencies point from application to commands/modules to services/repositories, not back into `app.ts`. Explicit typed registration is preferred to filesystem discovery for normal applications; dynamic loading remains useful when type guarantees cannot be preserved. Add official project scaffolding in 1.16.0; alternative transport templates follow transport support.

## Release process

Start from the previous tagged source archive where available. Produce a candidate ZIP and Git patch, record the baseline and limitations, and verify runtime tests, type assertions, full build, relevant integration/security tests and benchmarks before tagging. Never mark a mock-only build as stable. Include a migration note for changed behavior. Branch names use `develop/X.Y.Z`, tags use `vX.Y.Z`, and stable source archives use `yabai-vX.Y.Z-stable.zip` from `git archive`.

For 1.5.0 see [Lifecycle and authorization](LIFECYCLE.md). For 1.6.0 see [Scoped lifecycle and command groups](SCOPE.md). For 1.7.0 see [Macros](MACROS.md). For 1.8.0 see [Plugins](PLUGINS.md). For 1.9.0 see [Named models and advanced schemas](MODELS.md). For 1.14.0 see [Scheduler](SCHEDULER.md). Historical verification: 1.17.1 Core Independence passed 239 mocked runtime cases and independent core declaration checks. Current candidate: 1.18.4, based on the supplied v1.18.3 stable archive with Baileys 7.3.0. See [Connection lifecycle](CONNECTION-LIFECYCLE.md) for verification and live release gates.
