
## Architecture

- `src/command/router.ts`: groups exact literal names/aliases by prefix policy, indexes each group with a Map, and selects candidates before message cloning.
- `src/command/routing-state.ts`: shared routing revision, invalidated by changes to commands already observed by a router. No permanent command-to-router subscriptions are required.
- `src/yabai/command-map.ts`: tracks registry Map changes; registered entries support observable `cmd` assignment. Entries directly inserted into the public Map take a conservative fallback path, so subsequent mutation of the original entry remains visible.
- `src/command/prefix.ts`: shared first-token extraction for the router and matcher.
- `src/command/command.ts`: tracks known literal patterns, handles routing metadata changes, and revalidates local prefix caches when arrays mutate. The original matcher, scope checks, hears hooks, subcommands, validation and execution remain authoritative.
- `src/yabai/yabai.ts`: routes the text after synchronous `message` event listeners have run, then clones and dispatches only candidates concurrently.

## Routing guarantees and limitations

Ordinary names and aliases remain case-sensitive, and overlapping aliases still dispatch all registrations in registration order. Multiple matching prefixes use the longest prefix within each command's effective prefix policy. Global prefix changes and in-place changes of local prefix arrays are visible on the next dispatch. Empty global prefixes, explicit `prefix(false)`, empty prefix lists and whitespace retain matcher semantics. Custom regular expressions, hears hooks, subclasses, and externally inserted entries use fallback dispatch. A hears hook can still consume its own command or change its own message before matching. Scope checks and subcommand behavior remain in `Command.handle()`.

Command metadata can be changed through fluent builders or ordinary assignments. Reading a mutable `meta.pattern` (even for introspection) deliberately moves that command to fallback until `.name()` creates a new known literal pattern; this prevents false negatives from in-place RegExp edits. Replacing the entire metadata object also takes fallback, since the caller retains the original object. The enumerable `meta` property remains assignable, but redefining/deleting the property itself is no longer supported. Registered Map entries similarly retain assignable `cmd` properties but do not permit descriptor replacement. Arbitrary monkey-patching of a command's `handle`, private internals, or Map prototype methods after indexing is not supported; register the modified command again or use a subclass. The route is a candidate snapshot at message dispatch time: cross-command routing changes made during an in-flight hears/action affect subsequent dispatches, not retroactively omitted candidates. Global revision changes may rebuild other live routers on their next dispatch; unobserved command builders do not invalidate indexes.

For N registrations, index construction is O(N + A), where A is total indexed aliases (excluding prefix sorting/token work); steady-state routing is O(G + prefix/token work + F + K log K), with G prefix policies, F fallback entries, and K total candidates. Shared-prefix ordinary commands have expected O(1) map lookup independent of N. Local prefix arrays are grouped by reference so mutable contents remain visible; many distinct prefix policies or fallback commands can approach a full scan. Index rebuild happens on the first dispatch after a relevant change. Candidate sorting preserves registration order. Exact matching is not an O(1) guarantee for arbitrary regex or arbitrary prefixes.

## Validation

`npm test` runs the foundation regression suite and the router tests. New tests cover collisions, literal escaping, case sensitivity, prefix precedence, metadata edits, in-place arrays, mutable regex, hears composition, subclasses, direct Map edits, hot reload, full-scan differential comparison (170 combinations), and a `Yabai.handle()` integration test with synthetic messages. The 25 tests passed in an isolated Node 22.16.0 runtime, using transpiled source and mocked external IO dependencies (Baileys, NodeCache, pino, axios, file-type and FFmpeg). This is not a full TypeScript build or live WhatsApp validation. Offline `npm ci` could not obtain the cached xtend dependency. The installed global TypeScript is 5.8.3, not the version in the lockfile. Run `npm ci`, `npm run build`, `npm test` locally before tagging.

## Benchmark

Run `npm run benchmark:router` to reproduce. The benchmark compares candidate selection + cloning + matching + no-op handler dispatch against a full scan using the same command engine; it excludes index construction, WhatsApp network, database and actual handler work. Half the synthetic messages match an exact name/alias and half miss. Five hears listeners are always dispatched. Results are medians across three rounds, not production latency promises.

| Registered commands | Full scan visits | Indexed visits (mean) | Full scan ms/message | Indexed ms/message |
|---:|---:|---:|---:|---:|
| 105 | 105 | 5.5 | 0.1094 | 0.0081 |
| 1,005 | 1,005 | 5.5 | 0.9493 | 0.0100 |
| 10,005 | 10,005 | 5.5 | 16.7557 | 0.0069 |
