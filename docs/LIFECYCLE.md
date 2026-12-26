# Lifecycle and authorization (v1.5.0)

Yabai's dynamic command executor is the reference for the future execution compiler. This release introduces explicit control results, authorization stages, inherited admission policies, structured outcomes, and bounded redirects without requiring new dependencies.

## Quick start

```ts
import { Command, t, stop } from 'yabai'

export const kick = new Command()
    .name('kick')
    .scope('group')
    .guard(({ sender }) => sender.isAdmin() || stop('Permission denied'))
    .arguments({ target: t.user().fromContext().required() })
    .authorize(({ chat, args }) => chat.bot.isAdmin() &&
        !(args.target.lid && args.target.lid === chat.bot.lid) &&
        !(args.target.jid && args.target.jid === chat.bot.jid))
    .cooldown({ duration: 5_000, scope: 'sender', response: 'Please wait' })
    .action(async ({ chat, args }) => {
        const address = args.target.lid ?? args.target.jid
        return address && await chat.kick(address) ? 'User removed' : 'Unable to remove user'
    })
```

The guard is early and receives a shallow, readonly projection of `kind`, `sender`, `chat`, `key`, and `text`. Use a scope-specific guard when the policy requires group-only APIs. These are message-level fields, not arbitrary plugin decorators or leaf-specific data. `.authorize()` receives the full inferred command context after derive, validation and resolve. Both methods accept synchronous or asynchronous functions. Only `true` allows execution. `false` silently skips; `stop(response)` stops and optionally replies; `skip()` silently skips. Unexpected return values fail closed with `ExecutionError` (`INVALID_GUARD`). A guard returning `undefined` is not permission to proceed.

## Reference lifecycle

1. Routing, root hears hooks, matching and scope checks (existing behavior).
2. Construct the matched target's context.
3. Run early guards root-to-leaf in declaration order.
4. Derive, validate options/arguments, resolve (existing typed hook priorities).
5. Run the leaf's resolved authorization guards.
6. Check all inherited and local rate policies and admit atomically.
7. Run before-action hooks.
8. Execute action handlers sequentially and deliver each response.
9. Run after-action hooks, delivering each response.
10. Run local finalizers in reverse registration order, including composed finalizers.

The framework does not reorder already-delivered replies. Returning a control token directly from derive, resolve, before-action, action or after-action stops remaining stages. Returning a token from an error hook stops further error hooks; the outcome remains failed. Hears also accepts control results, but is independent of matched command authorization and consumes only that routing candidate. It does not create a command execution or invoke finalizers. Low-level `on()` hooks retain existing numerical priority behavior: priorities below `BEFORE_ACTION` execute before resolved authorization, and higher priorities execute afterwards. Prefer the typed stage APIs. For compatibility, ordinary truthy before-action results still short-circuit and truthy hears results still consume the candidate. Use explicit controls for new code, including `stop('')`, rather than relying on truthiness.

`stop()` accepts the same response forms as the ordinary response engine (strings, marked message content and arrays of supported responses); unsupported values may produce no reply. Control tokens must be returned directly, not embedded in response arrays.

## Inheritance and composition

```ts
const moderationPolicy = new Command().scope('group')
    .guard(({ sender }) => sender.isAdmin() || stop('Admin required'))

const admin = new Command().name('admin').use(moderationPolicy)
    .mount(child => child.name('ping').action('pong'))
```

Early guards and rate limits are inherited root-to-leaf by mounted descendants. Direct dispatch of a mounted command and ordinary `ctx.redirect()` also enforce its ancestor guards and rate limits. Identical guard function references are evaluated once per execution. `.use()` and `.merge()` copy registered policies and finalizers. Composition copies declarations at composition time; later changes to the source extension are not automatically propagated.

Resolved authorization is leaf-only in this release. The engine does not pretend that a parent's validated arguments, derived fields, or decorators exist on a child. Attempting to mount children on a command with resolved authorization, or add/compose resolved authorization onto an existing parent, throws. Use early guards for inherited access policies and leaf authorization for target-specific data. General scoped lifecycle propagation is the next roadmap milestone.

For the same reason, composing a command that is already mounted or has mounted children is rejected. Mounted instances retain a unique parent; copying them under another root would lose inherited policies. Use unmounted leaf extensions and explicit `.mount()` instead. The type checker rejects statically known nonempty subcommand trees; parent ownership and resolved-guard restrictions are also checked at runtime.

`meta.permissions` remains legacy metadata, not an authorization mechanism. Use an explicit guard. Application code, custom handlers, direct low-level APIs and subclasses remain trusted; guards do not sandbox JavaScript or protect against code that fabricates a message/context. Hears and application message listeners are separate event handlers and require their own authorization when appropriate. Role checks depend on the adapter's available group metadata.

## Rate limits

```ts
.rateLimit({ duration: 60_000, limit: 10, scope: 'sender', response: 'Too many requests' })
.cooldown({ duration: 5_000, scope: 'chat' })
```

Durations are positive integer milliseconds (up to 2,147,483,647); limits and `maxKeys` are positive safe integers. `cooldown()` is a fixed-window limit of one admission. `sender` is per sender across chats, preferring the adapter's phone-number identity when present; `chat` is per chat ID; `global` is shared within an application. The same policy declaration reused through composition/mounting shares a quota in that application. Different declarations or applications use independent quotas. These are not sliding windows or distributed limits. Identity alias normalization depends on adapter-provided IDs; a missing identity fails closed.

All applicable policies are checked before any quota is charged in one synchronous transaction. No charge occurs for early/resolved guard denial, failed validation or denial by another rate policy. Once admitted, an execution consumes quota even if a later hook stops it or the action fails. Each redirected invocation is a separate execution, including its inherited policies. Fixed windows start on first admission, use a monotonic clock, and expired buckets are removed lazily. The default maximum is 10,000 active keys per policy per application; when full, new identities fail closed (`POLICY_CAPACITY`) instead of evicting active quotas. A missing identity raises `POLICY_IDENTITY`; normal quota exhaustion stops with an optional reply. State is process-local, resets on restart, and does not coordinate workers or hosts. Scheduler/concurrency limits and persistent/distributed stores are not implemented here.

## Finalization and errors

```ts
.onFinally((ctx, outcome) => {
    switch (outcome.kind) {
        case 'completed':
            console.log(outcome.results.length)
            break
        case 'failed':
            console.error(outcome.stage, outcome.error)
            break
        default:
            console.log(outcome.kind, outcome.stage)
    }
})
```

Finalizers receive the partially initialized error context, because validation or dynamic context creation may have stopped early. They run LIFO for executions that enter the executor, including when an error handler throws. They do not run on unmatched messages, scope rejection, hears consumption, or context-construction failures before the executor. They should release only resources actually acquired. All finalizers are attempted even if one fails; failures are reported together as an `AggregateError` through the logger. Finalizers cannot return responses. The `ExecutionOutcome` records the primary execution outcome, not cleanup success.

`ExecutionError` carries a typed `code`: `INVALID_GUARD`, `REDIRECT_CYCLE`, `REDIRECT_DEPTH`, `INVALID_POLICY`, `POLICY_CAPACITY`, or `POLICY_IDENTITY`. Existing `ValidationError` continues to report schema issues. Error hooks receive an `Error`, which can be narrowed with `instanceof ExecutionError`. Unhandled failures are logged as before. Redirects reject cycles and allow at most 32 commands in a path; independent parallel sibling redirects have distinct paths. Scope mismatches remain no-ops. A handled failure inside a redirected command does not automatically become a failure in its caller; use finalization/error hooks to observe it. The existing `redirect()` return type remains `Promise<void>`.

## Verification

Run from an installed checkout:

```sh
npm ci --ignore-scripts
npm run build
npm run test:types
npm test
npm run benchmark:router
npm run benchmark:lifecycle
```

The candidate was built from the available v1.4.0 candidate (not a verified v1.4.0 tag). In the isolated development environment, the complete dependency installation was blocked by the uncached `xtend` tarball. TypeScript 5.8.3 emitted the implementation and reported the same 46 missing-dependency-related diagnostics on baseline and candidate (no added diagnostics and no type assertion diagnostics). Runtime tests used mock external modules, not a live WhatsApp connection: 53 baseline tests and 69 candidate tests passed. Local full dependency and build verification is still required before tagging. Mock modules and generated dist files are not part of the release archive.

### Synthetic performance (Node 22.16.0, mocked external modules)

Router benchmark, median of three rounds, indexed dispatch milliseconds per message:

| Commands | v1.4.0 | v1.5.0 | Average candidate visits (both) |
| ---: | ---: | ---: | ---: |
| 105 | 0.0070 | 0.0076 | 5.5 |
| 1,005 | 0.0072 | 0.0074 | 5.5 |
| 10,005 | 0.0096 | 0.0086 | 5.5 |

The new `benchmark:lifecycle` script measures matched command execution without network or reply delivery. Median of five rounds of 10,000 executions: plain 0.00280 ms; one guard 0.00329 ms; guard + validation + authorize + quota + finalizer 0.00696 ms. These are synthetic timings and vary between runs. No additional speedup is claimed. The future compiler should use the dynamic engine as its semantic reference.


## Follow-up in v1.6.0

Global command-tree visibility now supports inherited resolved authorization, typed context and ordinary lifecycle hooks. The v1.5 leaf-only restriction still applies to newly declared non-global resolved guards. See [SCOPE.md](SCOPE.md) for the current rules.
