
## Design

`Command` continues to own fluent declarations, generic type accumulation,
metadata identity and invalidation, composition, the subcommand tree, hook
registration and prefix caches. It delegates execution details to narrowly
scoped modules. The router still selects candidates only; the matcher is
responsible for actual matching, including custom regular expressions.

| Module | Responsibility |
| --- | --- |
| `command.ts` | Fluent builder, routing metadata, state and compatibility entry points |
| `metadata.ts` | Runtime metadata interface |
| `matcher.ts` | Authoritative prefix/name matching, nested subcommands, capture groups and query boundaries |
| `context.ts` | Target context creation and redirects |
| `validation.ts` | Argument and option hook factories, per-context flag parse cache |
| `executor.ts` | Hears hooks, before-action hooks, actions, after-action hooks and error processing |
| `hooks.ts` | Hook containers, priorities and subtype result merging |
| `response.ts` | Automatic response delivery and media response construction |
| `prefix.ts` | Shared prefix and token extraction |
| `router.ts` | Indexed candidate selection (unchanged) |

Flow: router → scope guard → hears → matcher → target scope guard → context →
executor (derive → options → arguments → resolve → before-action → actions →
after-action). Hook priorities remain configurable. Error hooks handle errors
from the executor, as before. Redirects enter the target context/execution
path without repeating name matching or hears. The flag parser cache is reset
at every execution, including redirects, and is keyed by context identity.

## Compatibility and deliberate limits

- No new runtime dependencies or root exports. Package manifests are updated
  to 1.2.0. Public fluent signatures and protected `buildContext` and
  `maybeResponse` overrides are retained, as are `handle` and `runCommand`.
- Internal helpers use explicit arguments/callbacks rather than exposing
  private fields or introducing a second mutable copy of command state.
  The matcher receives the raw pattern rather than reading `meta.pattern`,
  which would otherwise cause conservative router invalidation.
- The executor preserves target hook lookup, sequential handler and reply
  ordering, truthy before-hook cancellation, error normalization and response
  recursion. Hook registration/sorting and prefix caches stay in the builder.
- The existing message mutation, shallow cloning, decorator and redirect
  modification semantics remain unchanged. This is not a new authorization
  model, deep isolation guarantee, or redirect recursion guard. The v1.1.0
  routing snapshot and mutable metadata limitations still apply.
- Removed private method implementations are not extension points. Unsupported
  JavaScript monkey-patching of those internals may break. Async scheduling
  micro-details are not contractual. The new modules are internal rather than
  new supported public APIs.
- This release does not change generic inference, permissions, plugin APIs,
  or Baileys coupling; those are separate roadmap items.

## Verification

Run in an environment with the lockfile dependencies available:

```sh
npm ci --ignore-scripts
npm run build
npm test
npm run benchmark:router
```

The existing 25 tests plus 6 execution tests passed against **both** the
baseline and candidate, using actual transpiled TypeScript in Node 22.16.0
with mocked Baileys, NodeCache, pino, axios, file-type and FFmpeg. The additional
cases cover hook ordering and nested responses, regex captures/subcommand
query boundaries, concurrent validation, redirect context and protected
subclass overrides, error normalization, and hears mutation/cancellation.
The existing 170 router differential cases also pass.

Global TypeScript 5.8.3 transpilation reported zero syntax diagnostics. A
partial type check (without external dependency declarations) yielded the
same diagnostics as the baseline except for the additional missing `baileys`
import in `context.ts`. Emitted public and protected Command declaration
signatures were unchanged in that partial check; this is not a substitute
for a full build with the lockfile's TypeScript version. Offline `npm ci`
failed on an uncached `xtend` tarball. Full type checking and live WhatsApp
integration remain unverified.

Synthetic router benchmark, median of three rounds per version:

| Registrations | Baseline indexed ms/message | Candidate indexed ms/message | Visits in both |
| ---: | ---: | ---: | ---: |
| 105 | 0.0111 | 0.0103 | 5.5 |
| 1,005 | 0.0164 | 0.0128 | 5.5 |
| 10,005 | 0.0097 | 0.0105 | 5.5 |

These are short, noisy isolated runs, not evidence of a speedup or a production
latency guarantee. The workload is half hits and half misses with five hears
listeners, and excludes real IO, index construction and actual handler work.
