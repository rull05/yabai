# Scoped command composition (v1.6.0)

This release implements command-tree visibility and explicit groups, based on the v1.5.0 lifecycle engine. It is inspired by Elysia's scopes, but the boundary here is a mounted command tree, not a complete application/plugin graph. Application-wide plugin propagation is scheduled for v1.8.0.

## Message scope and lifecycle visibility

`scope('all' | 'group' | 'private')` controls which WhatsApp message kinds can execute a command. `as('local' | 'scoped' | 'global')` controls which ordinary declarations are exported to child builders.

| Visibility | Declaring command | Immediate children | Deeper descendants |
| --- | --- | --- | --- |
| local (default) | Yes | No | No |
| scoped | Yes | Yes | No, unless explicitly re-exported |
| global | Yes | Yes | Yes |

An ancestor's global declarations continue through a local or scoped intermediate command. A child that calls `.as('global')` explicitly re-exports its entire accumulated ordinary context, including any scoped fields it received. This is a builder-level policy, not per-hook visibility. `.use()` still explicitly composes leaf extensions into the receiving command; set visibility on the receiver to export those declarations. The extension's visibility does not implicitly change the receiver's export policy.

## Typed groups

```ts
import { Command, t, stop } from 'yabai'

const security = new Command()
    .scope('group')
    .guard(({ sender }) => sender.isAdmin() || stop('Admin required'))

export const admin = new Command()
    .name('admin')
    .use(security)
    .as('global')
    .state('requests', 0)
    .decorate('label', 'Administration')
    .options({ verbose: t.boolean().default(false) })
    .onBeforeAction(({ store }) => { store.requests++ })
    .mount(child => child.name('info').action(ctx => {
        // group context; typed label, store.requests and options.verbose
        return `${ctx.label}: ${ctx.store.requests}`
    }))
    .mount(child => child.name('settings')
        .mount(leaf => leaf.name('status').action(({ label }) => label)))
```

Register `admin` like any other command. Invoke `!admin info` or `!admin settings status`. An intermediate group needs a name and children, not a dummy action. An unmatched group-only command returns without executing the group's hooks or replying; add an explicit action to provide help or a fallback.

An application can also register a group directly:

```ts
app.group('admin', group => group
    .scope('group')
    .guard(({ sender }) => sender.isAdmin() || stop('Admin required'))
    .state('requests', 0)
    .mount(child => child.name('info').action(({ store }) => {
        return String(++store.requests)
    })))
```

`Yabai.group()` starts with global tree visibility and registers only the named root. The callback is synchronous and must return the supplied builder, with at least one mounted child and the original name. Nested groups are declared with `.mount()` callbacks. Child selectors continue using the existing exact-name matcher; nested regex/alias routing is not redesigned in this release.

## Exported declarations

The mounting callback receives the accumulated exported decorators, store, derive/resolve extensions, argument/option schemas, before/after/error hooks, resolved authorization (where permitted), and finalizers. Its types are narrowed to the appropriate message scope. It may add new fields without redefining inherited fields. Exported declarations are captured before mounting, not recomputed for every message. Parent declarations precede child registrations at equal hook priority. Finalizers run in reverse registration order, so child cleanup precedes inherited cleanup.

Inherited state uses forwarding accessors to the declaring store: primitive updates as well as object references are shared across the group. This is distinct from the existing explicit `.use()` state-copy behavior. Shared state is process-local and not transactional across asynchronous operations.

Hooks operate on the executing leaf's context: `ctx.command`, `ctx.subcommands`, `ctx.used`, and the raw query refer to the matched target, not the declaration owner. Actions, routing names, prefixes, aliases, and hears hooks are not exported. Hears retains its v1.5 routing-stage semantics. A root hears hook may consume a message before matching its children; a child hears hook is not separately run by nested matching.

Declare all ordinary exported fields, schemas and hooks before the first mount. The fluent API rejects additions to those exported declarations during or after mounting. Changing visibility after mounting is also rejected. State *values* may still change. Rebuild or hot-reload a tree to change its exported declarations. Do not mutate the low-level metadata or decorators directly to edit inherited declarations; those references are not an inheritance API.

## Authorization is not optional inheritance

Early `.guard()` policies, message scope restrictions and `.rateLimit()`/`.cooldown()` quotas remain inherited across the complete parent chain, regardless of visibility. They retain their v1.5 behavior and are not copied into each child. A newly registered early guard or quota is therefore effective on existing descendants for subsequent executions. Resolved `.authorize()` guards may now be exported from a `global` parent if declared before mounting; they execute against each leaf after inherited and local validation/resolve. Non-global resolved guards must remain leaf-only (a local child may still carry ancestor global guards). This avoids a policy silently disappearing at a deeper nesting level. Direct dispatch and framework redirects to descendants run the same policies. Scope mismatches, failed mount callbacks and incomplete builders cannot execute through supported dispatch paths.

Use `.guard()` for security that does not require resolved data, and `.authorize()` for decisions that do. Do not rely on visibility-scoped before-action hooks as a substitute for inherited authorization. User-supplied callbacks and low-level mutation are trusted code; this is not a sandbox for untrusted JavaScript.

## Composition and migration

- Ordinary local `.mount(existingCommand)` remains supported. When inheritance is required, use `.mount(child => child...)`, so the child can infer and validate its inherited context before registering its handlers. Direct mounting under an exporting parent is rejected even if the exported declaration is currently empty.
- Mount callbacks must return the same supplied builder, not an unrelated command or promise. Failed or pending builders (including leaked descendants) cannot dispatch. A child may be directly referenced or redirected to after successful mounting, with parent policies intact.
- Use a reusable extension or builder callback factory to construct groups for different parents. Copying/reparenting an existing mounted tree via `.use()` or `.merge()` remains unsupported. This avoids ambiguous parent and state ownership. A local parent may mount a standalone tree whose parent is not already set.
- Existing builder annotations with exactly three generic parameters default to local visibility. Prefer inferred builders or the exported `AnyCommand` type for heterogeneous command storage. `LifecycleVisibility` and `ChildCommand` are exported for typed extension APIs.
- Application-wide plugin dependency resolution, per-hook scope propagation, macro expansion and compiled execution are future milestones. This release does not claim Elysia's exact scope semantics.

## Verification

Baseline: uploaded `yabai-v1.5.0-stable.zip` (archive commit `4c9c1d309b0ff3b7cf799ba22f93991b77b81b97`). No additional dependencies.

- 78 runtime tests passed with external dependencies mocked (69 baseline tests, 9 new scope tests). New tests cover global and scoped inheritance, shared state, authorization and redirects, duplicate declarations, group-only behavior, sealing, failed callbacks, application groups and hot reload.
- `tests/types/scope.ts` adds positive inference and negative assertions. The partial type check with TypeScript 5.8.3 produced the same 46 missing-dependency diagnostics as the baseline and no new diagnostics.
- `npm ci --offline --ignore-scripts` failed because `xtend@4.0.2` is not cached. Full dependency installation, lockfile compiler build, and live WhatsApp integration must still be verified locally.

Synthetic Node.js 22.16.0 benchmark, mocked dependencies, no network. Router workload retains 5.5 average visits for 10,005 registered commands (median indexed 0.0088 ms vs 0.0104 ms baseline). Lifecycle medians were 0.00300/0.00357/0.00798 ms vs baseline 0.00280/0.00322/0.00700 ms for plain/guard/full-policy workloads. These small absolute differences are not evidence of a speedup; measure again on the actual dependency installation.

`npm run benchmark:scope` compares a plain nested action with a global workload that additionally executes derive, validation, authorization and a shared-state update (median of five rounds, 10,000 executions per round):

| Descendant depth | Plain local (ms) | Global workload (ms) |
| ---: | ---: | ---: |
| 1 | 0.00349 | 0.00722 |
| 4 | 0.00456 | 0.00826 |
| 8 | 0.00538 | 0.01027 |

The columns perform different amounts of work, so they are not an isolated estimate of scope overhead. Registration, network, database and reply delivery are excluded.
