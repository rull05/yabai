# Manifest — v1.16.0

Manifest is the developer-facing declaration snapshot layer. It is independent of the dynamic/compiled executor and eager/Prism context modes. It is **not** a transport protocol, command authorization system, state dump, or executable representation of an application.

## Application API

```ts
import { Yabai, t, type AuthState } from 'yabai'

export function createApp(auth: AuthState) {
    return new Yabai({ auth }).usePrefix('!')
        .command('search', seed => seed
            .description('Search the catalog')
            .alias('s')
            .arguments({ query: t.string().required() })
            .options({ limit: t.int().alias('l').default(10) })
            .action(({ args }) => args.query))
        .compile().prism()
}

// For an existing app:
// const manifest = await app.getManifest()
// console.log(await app.getHelp())
```

`getManifest()` prepares managed declarations if necessary, resolving asynchronous plugin factories and invoking synchronous declaration/macro builders. It does **not** call `run()`, transport connect, plugin start/stop hooks, command handlers, or schema validators. Preparation seals managed declarations as usual; configure the entire application before inspection. A failed declaration preparation rejects rather than returning a partial manifest. Existing running applications may inspect their already-prepared declarations using the API. Standalone registered commands are inspected without compilation or registration changes; subsequent declaration edits appear in a fresh snapshot. Managed commands outside the published ownership tree are omitted. `getHelp()` consumes a fresh snapshot.

Inspecting code is not a sandbox. User-provided plugin loaders, builders, metadata and module imports are trusted code and can have side effects. Use a separate declaration module and keep resource initialization inside the normal startup lifecycle. This release does not automatically infer capabilities of arbitrary adapters or inspect runtime workflow names.

## Manifest v1 contract

The root contains `manifestVersion: 1`, `frameworkVersion`, application kind, execution/context modes, optional configured scheduler, resolved plugins, global models/macros, and a flattened ordered command tree. `path` identifies an invocation; child paths use the mounted names. The top-level prefix is inherited by nested paths. The `routing` field distinguishes literal, pattern, custom, or non-routable declarations; arbitrary regex source and custom handler code are deliberately not exported. The array order preserves registry, plugin dependency, positional argument, and option declaration order. Equivalent declarations produce equivalent JSON without timestamps or compiled plan revision counters.

Each command contains:

- Static name, path, description, category, tags, aliases, usage, prefixes, message scope, lifecycle visibility and explicit hidden state.
- Arguments/options, named models, registered and applied macro names; schema metadata is recursively described.
- Effective inherited rate-limit and concurrency policies, shortest timeout, parser policy and Prism context requirement.
- Declared execution stage sequence and counts of guards, authorizers, handlers, wrappers, finalizers, error hooks and hears hooks. Stage projection is descriptive, not a compiled executable plan. Plan revision/cache state is not changed by inspection.

Plugin entries expose resolved direct dependency names, declared command names and lifecycle hook counts; lazy dependencies are not resolved a second time. The plugin list retains preparation order. Scheduler metadata describes configured capacity and shutdown mode, not live queues or counters.

`describeSchemaTree(schema)` returns a frozen recursive metadata tree: type, presence, async indicator, alias, description and ordered children for arrays, tuples, objects, records, unions, intersections and wrapping schemas (nullable, JSON, transforms and refinements). Native fluent clones preserve the shape. Custom/Standard Schema validators are opaque; unknown metadata is not guessed. The existing shallow `describeSchema` behavior is unchanged. This is not JSON Schema and does not export literal choices, defaults, arbitrary scalar constraint callbacks or full validation semantics. Accessor-backed schema metadata is not evaluated by the tree reader. Each schema traversal is limited to 10,000 nodes and depth 64; command snapshots are limited to 10,000 commands and depth 64.

Snapshots are recursively frozen, contain plain data, and never serialize entire app, command, schema or plugin instances. They exclude auth, live state, decorator values, handler results/source, database contents, policy denial responses, schema defaults and literal values. Static developer-authored names, descriptions and usage text are intentionally visible; do not put secrets into them. Manifest output is developer-facing and can disclose hidden/restricted route names; do not publish it automatically to users.

## Help

```ts
const help = await app.getHelp({ scope: 'group' })
const internalHelp = await app.getHelp({ scope: 'group', includeRestricted: true })
```

By default, generated help lists literal, action-bearing, non-hidden routes with compatible scope and no declared guard, authorizer, hears hook or restricted permission. `scope` defaults to only all-scope commands. `setHidden(true)` now explicitly hides that command and its descendants from generated help; it does not change routing. `includeRestricted` adds guarded routes with a restricted label, but not hidden or nonliteral routes. Option aliases and field descriptions are included. Variadic/rest labels are illustrative, not a full grammar. Authorization remains the responsibility of actual command policies and callbacks; arbitrary handler logic is not inferred. Terminal control characters are removed from help text.

## CLI

After building the repository, or installing the built framework package:

```sh
node dist/cli.js --version
node dist/cli.js doctor --json
node dist/cli.js manifest --app dist/app.js --output manifest.json
node dist/cli.js inspect --input manifest.json
node dist/cli.js inspect --app dist/app.js --json
node dist/cli.js help --app dist/app.js --scope group
node dist/cli.js benchmark --app dist/app.js --iterations 100 --json
node dist/cli.js init my-bot --template modular
```

The package exposes a `yabai` npm binary; use the same commands as `yabai ...` when installed locally. `--app` accepts a compiled ESM module exporting `createInspectionApp` (preferred), a default app/factory, or a named `app`. The factory receives no arguments. Use the generated `createInspectionApp` pattern to avoid reading/creating account credentials. Do not point inspection at a boot entry point that calls `run()`.

CLI app inspection uses a separate Node process with ordinary application stdout/stderr directed to stderr. This preserves machine-readable stdout even for direct file-descriptor logging. The worker rejects already-connected/starting managed apps, does not connect itself, and has a 30-second deadline. This is **not** a security sandbox: imports and declarations can execute arbitrary trusted code, access files/network, and produce their own unredacted logs. Only load code you trust. Raw framework/application exceptions are not printed by CLI error handling.

`inspect --input` reads a local JSON manifest without importing application code. It checks the supported format version and basic envelope, not a complete schema validator. CLI static inputs and worker results are limited to 8 MiB; large apps can use the API directly. `manifest --output` creates a new file and refuses to overwrite existing files. `doctor` is an informational runtime/optional-peer diagnostic, optionally checking prepared application declarations; it does not test live adapter capability or connectivity. `benchmark` measures manifest snapshot plus JSON serialization, not WhatsApp dispatch throughput. The existing source benchmark suites remain available through `npm run benchmark:*` individually.

Exit codes: 0 success (including informational doctor findings); 2 invalid command/flags/arguments; 1 inspection, I/O, unsupported manifest or other runtime failure.

## Project scaffolding

```sh
# Before registry publication, build and pack your local framework:
npm pack
node dist/cli.js init /absolute/path/my-bot --template modular --framework file:/absolute/path/yabai-1.16.0.tgz
cd /absolute/path/my-bot
npm install
npm run build
npm run inspect
npm start
```

Four templates: `minimal` (one app module), `standard` (plugin-based), `modular` (feature modules and config plugin), `monorepo` (npm workspaces with shared plugin and bot package). Every template separates app declarations and boot, contains a ping command, uses explicit Baileys peer dependency and TypeScript, and ignores auth/storage/database/environment files. Initialization only writes a newly created directory; it refuses to overwrite an existing one and never installs dependencies, starts the bot or creates credentials. The `--framework` option accepts an npm dependency specification; prefer an absolute `file:` tarball path for local development, especially workspaces. In the unlikely event of a write failure the incomplete directory is left for inspection rather than recursively deleting unknown files.

The separate `packages/create-yabai` initializer source provides the intended `npm create yabai@latest my-bot -- --template modular` experience **after** package-name availability, publishing permission and both publications have been verified. No registry publication is performed by this release. The framework currently retains its existing `main`/`types` and deep-import compatibility; formal package export boundaries belong to the Transport milestone.

## Verification and follow-up

```sh
npm run build
npm run test:types
npm run test:declarations
npm test
npm run benchmark:manifest
npm run test:scaffold
npm pack --dry-run
npm audit
npm audit --omit=dev
```

`test:scaffold` packs the framework, generates all four starters in fresh temporary directories, installs dependencies, builds, inspects each application and verifies no auth directory was created. It requires the real dependency registry or sufficient local caches. The isolated candidate was tested on Node 22.16.0 with mocked external dependencies and actual SQLite. Fresh installed-dependency TypeScript 7 builds, actual npm pack and starter installs, and current audits remain release gates. The candidate's generated starters were additionally transpiled and inspected using the local package and mocks; this is not an installed-dependency smoke test.

Deferred work: full static manifest schema validator, complete scalar constraint/literal introspection, explicit workflow declaration registry, richer capability-aware doctor, watch/reload tooling, package publication, transport-neutral package exports, and live integration tests. No new third-party dependency is added to the framework.
