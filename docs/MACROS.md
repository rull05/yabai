# v1.7.0 — Typed macro engine

Macros are reusable **declarations**, not runtime middleware. Register a factory with `macro`, compose its registry with `use`/`merge`, and select factories with `configure`. Expansion occurs synchronously once during command construction. Effects use the existing v1.5 lifecycle and v1.6 visibility APIs. There is no macro expansion step in the dispatch path.

## Quick start

```ts
import { Command, stop, t } from 'yabai'

const security = new Command().scope('group').macro({
    adminOnly: (enabled: boolean) => ({
        guard: ({ sender }) => !enabled || sender.isAdmin() || stop('Admin required'),
    }),
    cooldown: (duration: number) => ({
        cooldown: { duration, scope: 'sender', response: 'Please wait' },
    }),
})

const moderation = new Command().name('kick').use(security)
    .configure({ adminOnly: true, cooldown: 5000 })
    .arguments({ target: t.user().fromContext().required() })
    .action(async ({ chat, args }) => {
        const address = args.target.lid ?? args.target.jid
        return address && await chat.kick(address) ? 'User removed' : 'Unable to remove user'
    })
```

`configure` accepts only registered names and their parameter types. A factory with no parameters is selected with `true`. Factories must be synchronous, although lifecycle callbacks they declare may be asynchronous. Configuration is trusted application code; TypeScript parameter annotations do not validate JavaScript or untrusted configuration at runtime. Validate external configuration in the factory (e.g. with `t.int().required().parse(input)`) before producing effects.

## Context inference and nested expansion

```ts
const pagination = new Command().macro({
    page: (limit: number) => ({
        options: { limit: t.int().min(1).default(limit) },
        state: { requests: 0 },
        decorator: { label: 'search' as string },
        derive: () => ({ startedAt: Date.now() }),
    }),
}).macro({
    search: (limit: number) => ({
        configure: { page: limit },
        arguments: { query: t.string().required() },
        tags: ['search'],
    }),
})

const search = new Command().name('search').use(pagination)
    .configure({ search: 10 })
    .resolve(({ options }) => ({ doubled: options.limit * 2 }))
    .action(({ args, options, store, label, startedAt, doubled }) => {
        store.requests++
        return `${label}: ${args.query}, ${options.limit}, ${doubled}, ${startedAt}`
    })
```

Register dependencies in an earlier `macro()` call so TypeScript can check nested configuration names and parameter types. Runtime graph validation also handles forward references from JavaScript. Nested effects are installed before parent effects. The factory itself runs first to discover dependencies. Multiple references to the same dependency deduplicate.

Guaranteed fields from selected factories and nested dependencies are inferred in the resulting builder, including schema presence, state, decorators, derive and resolve return values. Optional config keys, conditional output fields, and broad index-signature fields do not promise context properties. Control-token branches in derive/resolve are excluded from successful context inference.

Callbacks inside an effect descriptor are contextually typed against the builder **at macro definition time**, not against other effects in that same descriptor or its nested macro dependencies. For strongly typed dependent work, register a normal `.derive()`, `.resolve()` or `.authorize()` after `.configure()` as above. TypeScript cannot guarantee arbitrary dynamic effect keys or casts; runtime collision checks remain authoritative.

## Supported effects

| Effect | Existing declaration API |
| --- | --- |
| `configure` | Nested macro selections |
| `decorator`, `state` | `decorate`, `state` (one entry per key) |
| `arguments`, `options` | Schema registration |
| `derive`, `resolve` | Typed context extension stages |
| `guard`, `authorize` | Strict early/resolved authorization |
| `rateLimit`, `cooldown` | Existing admission policies |
| `onBeforeAction`, `onAfterAction`, `onError`, `onFinally` | Lifecycle hooks |
| `category`, `tags` | Metadata (receiver category wins when already set; tags are merged) |

A factory returns a plain object. Optional effects may be omitted. `action`, routing identity, message scope, arbitrary method calls, and unknown effects cannot be injected. Macro callbacks receive normal lifecycle context and execute in their existing stages. Macro metadata types conservatively widen category/tags while retaining command identity.

## Composition, identity and visibility

- Definitions alone install no behavior. `use` and `merge` compose their registries; ordinary effects already applied to an extension also compose through the existing command API.
- Same-name definitions with different factory identities are rejected. Composing the same definition reference is safe. Structurally incompatible definitions are also rejected in typed composition.
- Per command, an applied macro name and factory identity are tracked. Re-selecting the same input is idempotent using `Object.is`; a different input fails instead of silently changing an installed policy. Object inputs use reference identity, not deep equality. Treat them as immutable; changing an input object will not re-expand it.
- TypeScript conservatively rejects reconfiguration when inferred fields would collide with fields already installed, even if the runtime input would be identical. Repeated guard-only configuration is allowed if the input is unchanged.
- Composing two already-configured extensions with an overlapping applied macro name fails rather than guessing how to merge duplicated effects.
- Macro definitions are local to the builder. Children can explicitly compose a macro library with `.use()`. Already-expanded ordinary declarations propagate according to `.as('local' | 'scoped' | 'global')`; early guards and rate policies retain their existing inheritance. Configure exported declarations before mounting children. Application-wide macro libraries are a future plugin-engine responsibility.
- The applied ledger belongs to the builder, not to descendants inheriting effects. Avoid independently reapplying a macro already inherited from a parent.
- `getMacroNames()` and `getAppliedMacroNames()` return frozen name snapshots without exposing configuration inputs. They are not a full manifest.

## Safety and failure semantics

Expansion validates names, records, effect keys, factories, dependencies and bounded graph traversal. Cycles report their path. The limit is eight levels and 256 visits per configure call, including repeated dependency edges. Type inference uses the same finite depth. Unknown macro names, duplicate definitions, changed configuration identity, invalid descriptors and graph limits produce `MacroError` with a code. Existing schema, policy and context validation errors retain their original error classes.

`configure` stages effects on an isolated command extension and commits through the existing composition checks only after successful expansion. Failed declarations do not install their staged schemas, decorators, state, policies or hooks and do not update the applied ledger. Existing static schema, state and decorator collisions are validated during composition; dynamic context keys are checked during execution. The typed API checks known field collisions between selected factories and existing context. This transaction covers framework declarations, not arbitrary external side effects of user factories; write pure factories and avoid mutating the receiver or external configuration from within them. Direct metadata mutation, frozen or externally altered stores, explicit type casts, subclass overrides and stale mutable builder references retain the limitations of the existing framework.

Macro-generated guards cannot bypass the existing guard stages, nested authorization or redirects. Cooldowns use the existing process-local quota implementation. Reloading a command builds a fresh registry/ledger and normal declarations; an import or expansion failure leaves the previous registered command intact.

## Verification

- 78 existing runtime tests plus 11 macro tests (89 total), including dependency ordering, diamond deduplication, failed expansion rollback, type-relevant collisions, graph bounds, invalid factory results, scope inheritance, redirects, cooldown admission, and reload.
- `tests/types/macro.ts` includes positive and negative compile-time assertions for parameters, nested dependencies, context inference, optional configurations, reserved/duplicate fields, and composition conflicts.
- Offline dependency installation fails at uncached `xtend@4.0.2`. The runtime suite used emitted TypeScript 5.8.3 code and mocked external dependencies. Partial `tsc -p tsconfig.types.json` diagnostics match the v1.6.0 baseline (46 dependency-related diagnostics; no new diagnostics). Full lockfile build and live WhatsApp testing remain unverified.
- `npm run benchmark:macro` compares equivalent direct and macro-configured commands. On Node 22.16.0 with mocked dependencies, one run measured median construction 0.00265 vs 0.01208 ms, and dispatch 0.00883 vs 0.00809 ms. The 52,000 macro dispatches caused zero further factory expansions. Timing is synthetic and noisy; no new speedup is claimed.
- The existing indexed router benchmark still reports 5.5 average candidate visits at 105, 1,005 and 10,005 registrations in its standard workload.

Run `npm ci --ignore-scripts`, `npm run build`, `npm run test:types`, `npm test`, and the router/lifecycle/scope/macro benchmarks before tagging. No dependencies were added.

## Next milestone

v1.8.0 will extend the composition model to the application: typed application plugins, sync/async dependency resolution, identity, startup/shutdown and lifecycle visibility. Macros already resolve to ordinary command declarations; future compilation can consume these without introducing a second runtime execution mechanism.

### Portable exported command types

The action builder retains a named `YabaiActionHandler` signature in metadata
rather than the inferred structural callback type. This avoids expanding the
entire transport context into declarations for exported commands. Callback
context inference and return types are preserved, including literal string
responses. Returning dependency-private types directly from an action can
still require an explicit public return type.
