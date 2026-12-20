# Execution compiler (v1.11.0)

The closure compiler is opt-in. The dynamic interpreter is the reference and remains the default while compiled behavior is validated in production. No generated source, `eval`, new dependencies, or transport changes are required.

```ts
const app = new Yabai({ auth })
    .usePrefix('!')
    .use(myPlugin)
    .command('ping', seed => seed.action('pong'))
    .compile()
await app.run()
```

`.compile()` selects the compiled engine synchronously and warms currently registered command trees. Async plugin commands are constructed and compiled before registry publication during `prepare()` or `run()`. Standalone `prepare()`/`run()` warms registered commands; later registrations, reloads, and redirects to standalone unregistered commands are compiled lazily. `app.useExecutionMode('dynamic')` selects the reference engine for subsequent executions. Mode changes do not reset application state, policy buckets, or in-flight plans. Both APIs return `this` to preserve generic composition.

## Plan semantics

A plan captures the sorted hook descriptors, root-to-leaf guard chain, resolved guards, policy references, action functions, error hooks and reverse-order finalizers. The compiler builds closures for nonempty stages and a specialized single-action closure. Plans capture declarations, not execution context or callback results. Each execution still builds its own context and performs the same validation, authorization, quota admission and response delivery. Scope, managed ownership, routing and redirect checks remain outside the plan. An error hook may throw; cleanup still runs, as in the interpreter.

`command.getExecutionPlanInfo()` warms or refreshes a plan and returns a frozen, metadata-only snapshot containing `revision`, `stages`, `handlers`, `finalizers`, and `errorHooks`. It does not expose a callable handler. For an ordinary single-action ping, stages are `['action']`; finalizers and error handlers are counted separately. Stage entries may repeat for distinct before hooks. The revision is local to each command and increases on recompilation, not on every dispatch.

## Invalidation

A single cached plan per command records ancestor identities and declaration revisions. New guards, rate policies, resolved authorization, hook registrations, `.use()`/`.merge()`, scope snapshots and macro expansion invalidate affected plans through those revisions. Public action arrays are still mutable: compare handler count and ordered identities on reuse, so direct replacement, insertion, removal and reordering are detected. A mount changes the ancestor chain. A hot-reloaded command is a new command identity and gets a new plan; old in-flight calls retain their captured plan. Ancestor revisions are conservative, so unrelated local ancestor hooks may also invalidate descendants. Validation and scope checks continue to read live metadata as in the dynamic engine.

Compiled validation additionally caches parser definition records and alias maps on first validation when schema and alias metadata are frozen data properties and policy is absent or an immutable normalized policy. Ordered map entries and policy identity are checked before each reuse; mutable schemas/policies use the dynamic parser. This cache is weakly keyed by command. Model resolution and validator closures were already prepared at declaration time. It is not a code-generated schema compiler; lexing, binding, async validation and context-dependent checks still execute for each input. Native decoder implementations are unchanged.

## Action wrappers

```ts
new Command().name('ping')
    .wrap(async (ctx, next) => {
        const result = await next()
        return typeof result === 'string' ? result.toUpperCase() : result
    })
    .action('pong')
```

Wrappers apply to each action on the command, first registered is outermost, and are copied by explicit command composition. They do not propagate by visibility or wrap an entire application pipeline. Application declaration roots reject wrappers. Guards, validation, authorization and quota admission happen before wrappers. A wrapper may choose not to call `next`, transform its result or handle its error; call/await `next()` to propagate the original result and error. `next()` can be called at most once and only while the wrapper is active; a duplicate or late call throws `ExecutionError` with code `INVALID_WRAPPER`. If a wrapper starts a continuation but fails to await it, the framework drains it before finalization and the wrapper's result/error remains authoritative. Use `return await next()` for ordinary transparent middleware. The declared action metadata still describes the original action; wrapper results are `unknown` rather than falsely asserting the original return type.

## Verification and limitations

- `npm run benchmark:compiler` compares dynamic and compiled matched-message dispatch and reports plan recompilations. Network and response delivery are excluded.
- `tests/compiler.test.mjs` exercises both engines, mutation, parser invalidation, inherited policies, redirect paths, mode switching, concurrent quotas and action wrapping. The full existing suite should also pass.
- No generated JavaScript, whole-handler source inference, synchronous end-to-end execution, or managed hot reload is introduced. Callbacks and response delivery preserve async semantics. The compiled engine specializes stage presence and single action dispatch; it does not promise identical microtask interleaving for concurrent user callbacks. Public metadata is deliberately not frozen by the compiler. Private internals must not be mutated outside the API.
- App ownership checks are never cached. Direct action-array mutation is supported for ordinary arrays; arbitrary accessor/proxy behavior and mutation of private hook storage are unsupported.
- The execution plan cache is bounded to one plan per command; parser caches are weak. A currently executing call can retain a superseded plan until completion. The command's own state and rate-limit buckets are not copied into the plan.
- Full dependency installation, TypeScript 7 declaration emission and live adapter integration remain local release gates if unavailable in the development environment.
