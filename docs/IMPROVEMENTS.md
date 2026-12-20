

## Changes

- Flag parsing always advances. `--` terminates flag parsing; negative numeric values and embedded `=` are supported; unknown or unsafe flag names are rejected. Boolean flags no longer consume ordinary positional words. Flags are parsed once per command execution even with multiple option declarations.
- Required options are checked; boolean arguments and user mentions are validated through the appropriate validator. Multiple argument declarations use the target command's positional ordering.
- Command scope is checked for hears hooks, matched commands, subcommands and redirects. A truthy before-action hook result short-circuits actions and after-action hooks. Child command context receives its own decorators, store and subcommands. Prefix matching allows the default empty prefix and handles whitespace correctly.
- Composition retains the receiving command's routing identity and prevents conflicting group/private scopes; merging plain objects no longer flattens class instances or processes prototype-pollution keys. Command registration tracks all names exported by a file; reload validates candidate exports before replacing old entries.
- Connection lifecycle awaits socket creation/teardown, guards duplicate connections and stale events, prevents reconnect after stop, and uses bounded exponential reconnect delay (1–30 seconds). Group update batches are processed, protocol edit messages are normalized once, and errors in event handlers are reported. Socket creation can be injected for testing. `run()` still does not wait for WhatsApp authentication or the open event; use `onStart()` for readiness.
- Removed explicit MongoDB credential URI logging and the global process listener-limit mutation. Declared the directly imported runtime packages `@hapi/boom`, `file-type` and `pino` using the versions already present in the lockfile. Added Node types to the TypeScript configuration.

## Behavior changes to review

- Unknown flags now produce errors instead of being silently ignored. The default empty prefix now matches bare command names. Use `usePrefix('!')` if explicit invocation is preferred.
- A truthy before-action hook result now stops execution (including after-action hooks); return `undefined` to continue. `true` can stop execution without replying. Parent hooks are not automatically inherited by mounted child commands; compose shared guards explicitly with `.use()`.
- `.use()` preserves receiver name, prefix, aliases, description, usage and permissions instead of replacing them with an extension's defaults. Conflicting scopes throw. Mounted commands cannot be attached to multiple parents through `.mount()`.
- Public `parseFlags` now returns a null-prototype flags object. Quoted shell-style token parsing is not introduced in this pass.

## Verification

14 Node regression tests passed using actual transpiled implementation modules with a minimal entry point and mocked external transport/media dependencies (Node 22.16.0, globally available TypeScript 5.8.3). Transpilation produced zero diagnostics. The package declares TypeScript 7.0.2; the full project build and live Baileys integration could not be validated because `npm ci --offline` failed with `ENOTCACHED` (missing dependency archives, including xtend). The isolated run is not a full type check or end-to-end test. The supplied tests use the normal compiled project when run in a dependency-equipped environment.

```sh
npm ci --ignore-scripts
npm run build
npm test
```

## Remaining work

Indexed command routing, stronger type-level composition guarantees, explicit permissions middleware, message clone isolation, quoted flag parsing, full integration tests, and transport-independent core architecture remain future work. Dispatch still visits each registered command; no throughput improvement is claimed without a benchmark.
