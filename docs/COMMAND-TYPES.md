# Command type system (v1.4.0)

This release aligns the fluent builder's accumulated type information with the execution engine. No new dependencies are required.

## Typed shared state

```ts
import { Command, t, type InferContext } from 'yabai'

const counter = new Command()
    .name('counter')
    .state('count', 0)
    .decorate('version', '1.4.0')
    .options({ increment: t.int().min(1).default(1) })
    .resolve(ctx => ({ nextCount: ctx.store.count + ctx.options.increment }))
    .action(ctx => {
        ctx.store.count = ctx.nextCount
        return `[${ctx.version}] Count: ${ctx.store.count}`
    })

type CounterContext = InferContext<typeof counter>
```

`command.store` and `ctx.store` refer to the same mutable object for a command. Primitive values retain their inferred widened type; explicitly pass a wider type when necessary (for example `.state('current', null as string | null)`). Duplicate keys and prototype keys are rejected. State persists across messages, not across process restarts. Concurrent read/modify/write sequences around `await` still need synchronization.

## Lifecycle context

| Stage | Context |
| --- | --- |
| `hears` | Message only, with scope |
| `derive` | Message, matching fields, raw string tokens, decorators, store, prior derives; no typed validated options or resolves |
| `options` / `arguments` | Schema validation |
| `resolve` | Validated options and named arguments, raw positional array, prior derives and resolves |
| `onBeforeAction` / `action` | Full inferred context |
| `onAfterAction` | Full context plus `result: unknown[]` (all executed handlers' results) |
| `onError` | Static context and store; partial validated and dynamically computed fields |

Derived fields are no longer represented as static decorators. Results of derive/resolve must be plain objects with string keys. Reserved message/execution keys and overlapping extension fields are rejected at type-check time when their names are known. Runtime checks reject actual collisions before adding any keys from the result; they cannot know dynamic result keys until execution. Do not return class instances, symbol-keyed fields or arbitrary dynamic dictionaries as context extensions. Use a named field containing such a value instead.

`onBeforeAction` priorities must be finite and at least 5. Use `derive` for preprocessing. The low-level `.on()` API, explicit casts, direct metadata changes and direct mutation of context objects remain escape hatches, not protected by the staged type guarantees. Mutable fluent builders must be used through their latest returned type, rather than retaining stale aliases and changing their configuration after registration. Configure command declarations before concurrent dispatch.

## Composition and subcommands

`.use(extension)` composes hooks and configuration; `.merge(extension)` additionally appends its action handlers. Both accumulate inferred state, decorators, derives, resolves, validated arguments/options and child command types. Duplicate state, decorator, schema or child names are rejected before ordinary composition mutates the receiver. Duplicate dynamically returned fields fail during execution. Primitive state entries are copied into the receiver; object values are shared by reference. The receiver's store object remains stable. Category metadata retains the receiver's category unless empty.

A command can narrow its scope from `all` to `group` or `private`; changing a narrowed scope to another scope or widening it is rejected. Explicitly constructing `new Command<'group'>` requires `{ scope: 'group' }`. Composition rejects incompatible scopes and uses the intersection of both scopes. `ctx.kind` is a discriminator for group/private messages; group mentions can refer to private senders.

Mounted children must be compatible with their parent's scope. A mount callback receives a new builder with the parent's scope. Duplicate child names are rejected at runtime; `getSubcommands()` and `ctx.subcommands` expose a read-only snapshot of actual Command instances (not metadata). Composed child instances retain their original parent references; this release does not redesign extension ownership or mounting trees.

`ctx.redirect(target, input)` accepts only `text`, `query`, and raw `args`. A replacement query is tokenized when no explicit tokens are provided. Redirects cannot replace sender, connection, scope, store, options, or other trusted context fields. The target builds and validates its own context.

## Compatibility notes

- Duplicate decorators/state no longer overwrite prior entries; update existing typed store values directly.
- `.derive()` cannot assume `.options()` or `.arguments()` are already validated even if declared earlier. Use `.resolve()` for validated values.
- `.onError()` callers must check potentially absent validation and resolver fields.
- `SingletonBase` now includes `store` and `derive` fields; custom explicit generic declarations must include these.
- `ctx.args` retains its positional array and named properties. Tokenization and schema API are unchanged.
- This is not a security sandbox for plugins, nor a complete solution for generic aliasing, arbitrary low-level hook priorities, mutable metadata or async state races.

## Verification

Run `npm ci --ignore-scripts`, `npm run build`, `npm run test:types`, `npm test`, and `npm run benchmark:router` before tagging.

The baseline is the previously delivered v1.3.0 candidate (the tagged archive was not supplied in this turn). The supplied Codespaces log verified the prior release. This revision includes seven new runtime regression tests and positive/negative compile-time assertions. Local isolated testing transpiles the actual source with TypeScript 5.8.3 and mocks external runtime dependencies; it is not a full lockfile build or WhatsApp integration test.
