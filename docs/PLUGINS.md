# Application composition and plugins

## Transport-free Yabai plugins (v2.0.0-alpha.2)

A plugin is a normal `Yabai` declaration without a transport. Only the root application
connects, owns runtime configuration, and dispatches messages.

```ts
import { Yabai, type TransportAdapter } from 'yabai'

const ping = new Yabai()
    .decorate('greeting', 'Pong!')
    .command('ping', c => c.action(({ greeting }) => greeting))

export function createApp(transport: TransportAdapter, config: { OWNER_JID: string }) {
    return new Yabai({ transport })
        .withOptions({ prefix: '!' })
        .extend(seed => seed.guard(({ sender }) => sender.jid === config.OWNER_JID))
        .use(ping)
        .command('hello', c => c.action(({ greeting }) => greeting))
        .compile().prism()
}
```

`new Yabai({ name: 'ping' })` gives a plugin a stable diagnostic name; otherwise
Yabai generates a unique process-local name. Plugins support `use`, `extend`,
`decorate`, `state`, `model`, `command`, `group`, `onApplicationStart` and
`onApplicationStop`. Direct instances, default module exports, promises and lazy
loaders share the same dependency graph as `YabaiPlugin`. The same instance is
deduplicated per root; cycles, conflicting names and incompatible declarations
are rejected. A connected or unconnected transport-owning application cannot
be mounted as a plugin.

The root owns the prefix, scheduler, ingress, transport events, conversation store,
Prism and compiled execution settings. Call `run()` and `stop()` only on the root.
Root policies apply to plugin commands, and plugin decorators/state/models/macros
flow into the root through `.use()`. `prepare()` / `getManifest()` can inspect a
transport-free declaration without connecting; a plugin manifest has no transport.

Unlike the immutable `YabaiPlugin` builder below, `Yabai` is a mutable fluent
builder. Finish building plugins before composing them: declarations are sealed
when first resolved by a root (or prepared directly), and the same sealed plugin
can be reused across multiple roots. Each root builds its own command tree and
state container. Objects supplied directly to `decorate` or `state` retain their
reference semantics; use an extension to create fresh objects for each root.

The remaining examples use the existing immutable `YabaiPlugin` API, which is
still supported by the same composition engine.


Yabai is now a typed application composition container as well as a standalone command framework. A composed application has one non-routable global declaration root. Each top-level command is mounted under it, then indexed independently. Existing command context, schemas, guards, rate policies, macros and lifecycle execution are reused.

## Quick start

```ts
import { Yabai, YabaiPlugin, t } from 'yabai'
import { useMultiFileAuthState } from 'baileys'
import { createTransport } from '@yabaijs/baileys-adapter'

const transport = createTransport({ auth: await useMultiFileAuthState('auth_info') })
const database = new YabaiPlugin({ name: 'database' })
    .extend(seed => seed.decorate('db', { find: (id: string) => ({ id, name: 'Ada' }) }))
    .state('queries', 0)
    .onStart(({ db }) => { console.log('Database ready', !!db) })
    .onStop(() => { console.log('Database stopped') })

const profiles = new YabaiPlugin({ name: 'profiles' })
    .use(database)
    .extend(seed => seed.resolve(({ sender, db }) => {
        const address = sender.lid ?? sender.jid
        if (!address) throw new Error('Missing sender identity')
        return { user: db.find(address) }
    }))
    .command('profile', seed => seed.action(({ user, store }) => {
        store.queries++
        return user.name
    }))

export const app = new Yabai({ transport })
    .use(profiles)
    .usePrefix('!')
    .state('requests', 0)
    .extend(seed => seed.macro({ quota: (ms: number) => ({ cooldown: { duration: ms, scope: 'sender' as const } }) }))
    .command('ping', seed => seed.configure({ quota: 1000 }).action(({ store }) => {
        store.requests++
        return 'pong'
    }))
    .group('admin', seed => seed.scope('group').guard(({ sender }) => sender.isAdmin())
        .mount(child => child.name('info').configure({ quota: 1000 }).action(({ user }) => user.name)))

await app.run()
```

`command(name, seed => seed.action(handler))` deliberately uses the existing fluent command builder, not a direct handler/options overload. This keeps stage-specific context inference, scope narrowing, validation and configuration in one API.

## Plugin declarations

`new YabaiPlugin({ name })` creates an immutable builder: keep the returned instance from each fluent method. `use(source)` adds a dependency; `extend(seed => ...)` adds declarations; `decorate`, `state`, `command`, `group`, `onStart`, and `onStop` are convenient typed operations. Plugin names must be nonempty and trimmed. A plugin may depend on a direct instance, `{ default: plugin }`, a promise of either, or a zero-argument sync/async loader returning either. `app.use(import('./plugin.js'))` and `app.use(() => import('./plugin.js'))` both work; only the second defers the import itself. Modules must export the plugin as `default`.

Plugins are resolved in dependency-first order, preserving registration order among independent dependencies. The same instance is deduplicated once per application, even through diamond dependencies or different sources; the same lazy loader is invoked once per preparation. Distinct instances with the same name are errors, not silent overrides. Cycles report the dependency path. Graph resolution is iterative and bounded to 10,000 distinct plugins. Plugin declarations have no startup side effects by default. Already-started promise rejections are observed immediately and reported by prepare.

`extend` receives a typed global `Command` builder seeded with known dependency context. It must synchronously return the supplied builder, keep its scope `all` and visibility `global`, remain unnamed, and have no action, hears hook or subcommand. Use `extend` for ordinary `derive`, `resolve`, schemas, macros, guards, rate limits, and lifecycle hooks. Use separate `command` or `group` declarations for routable commands. Both application and plugin `command`/`group` callbacks must synchronously return the supplied named builder without changing the name. A group must have children.

All plugin extensions execute in dependency order, followed by application extensions in declaration order. Command and group factories run after **all** extensions. Only the types visible at the declaration site are promised. Every application extension currently has global visibility across the managed command tree; private/local plugin namespaces and named models are not implemented. Application macros are available in deep descendants, but command-local macro definitions remain local. Applied application macros propagate with exported declarations; nonexported local effects do not become inferred child fields. Guards and rate policies remain inherited even through local scopes. A repeated local macro can therefore add another inherited rate policy if it is separately configured in a descendant.

Type-level composition rejects incompatible overlapping field types and cross-stage collisions. Equal field types may represent a deduplicated shared dependency, so the runtime graph checks actual identity and duplicate static declarations. Dynamic derive/resolve collisions still fail during execution, where their actual returned keys are known. Plugin dependency and application builder generics use named public types; ordinary action return inference is preserved.

## Preparation and lifetime

`await app.prepare()` resolves plugin sources, stages extensions and command factories, checks declarations, and publishes a new command registry only if all staging succeeds. It does not connect or run start hooks. The application becomes sealed when preparation starts. Composition failures leave no published managed commands and are sticky; create a new application to retry a changed declaration. Arbitrary external side effects in user factories cannot be rolled back, so declaration callbacks must be pure.

`app.applicationContext` provides static decorators and the shared `store` after prepare; per-message derived and resolved fields are not lifecycle context. `app.store` exposes typed mutable state. Command trees share primitive state cells through forwarding accessors. Object values supplied directly to `.state` or `.decorate` are retained by reference; allocate resources in `extend` to create per-application instances. State survives a successful stop/restart. `pluginNames` is a frozen dependency-ordered name list and `applicationPhase` exposes the current state.

`run()` prepares if necessary, awaits every plugin start hook in dependency order, then application start hooks, then starts the transport. Concurrent calls share one startup. No managed message dispatch is admitted before startup hooks finish. `run()` still follows the existing adapter connect contract (socket setup, not necessarily an online WhatsApp connection). Existing app `onStart`/`onStop` remain transport events; use `onApplicationStart`/`onApplicationStop` for awaited application hooks. Plugin hooks receive `{ ...decorators, store }`, not a connection or per-message context.

`stop()` closes admission immediately, waits for already-admitted `app.handle()` calls, disconnects the transport, and runs application and plugin stop hooks in reverse dependency/registration order. A partial startup failure rolls back all entered plugins, including the failing plugin. Stop hooks must tolerate partially initialized resources. Cleanup attempts every stop hook even after errors and reports aggregate failures. After failed cleanup, restart is rejected; after successful cleanup, restart reuses prepared declarations. Stop during startup waits for the current asynchronous hook to settle and cancels further initialization. No forced timeouts or abort of arbitrary hooks/handlers exists yet; never await an indefinitely pending hook. Lifecycle methods cannot be awaited from within their own lifecycle or managed message callbacks (explicit error rather than deadlock). Manage shutdown from the external process boundary. Reconnects do not reinitialize plugins.

## Standalone versus composed applications

Legacy `app.register(new Command(...))`, `loadCommand`, `loadCommandsFrom`, and `reloadCommand` continue to work in standalone mode. Composed mode begins with `use`, `extend`, `decorate`, `state`, `command`, `group`, or application lifecycle hooks. The two modes cannot be mixed, including starting a standalone app then adding plugins. This prevents commands from accidentally skipping global policies. Migrate a standalone command to an explicit builder factory:

```ts
app.command('ping', seed => seed.action('pong'))
```

The callback form with contextual inference is generally preferred. `app.decorate` now adds an application context field, rather than overwriting arbitrary application instance properties. `app.group` now stages registration until prepare; callbacks are validated then. Standalone `Command.mount` semantics remain unchanged. Managed `hears` hooks are rejected because their pre-match execution would bypass application authorization; the future typed event engine will provide a separate listener path. `app.onMessage` is still a raw event hook and is **not** subject to command authorization.

Managed redirects must target a member of the same published command tree. Direct dispatch of managed commands outside `app.handle()` is rejected. The public legacy `commands` map is still mutable, but inserting foreign commands does not add them to the policy tree. Treat managed declarations and the registry as sealed after prepare; arbitrary monkey-patching of trusted JavaScript objects is not a security boundary. Managed hot reload/recomposition is deferred to the compiler revision model; create a new app for changed declarations. Standalone hot reload is unchanged.

## Verification and limits

- Run `npm run build`, `npm run test:types`, `npm run test:declarations`, `npm test`, `npm run benchmark:plugin`, and `npm run benchmark:router` before tagging.
- The isolated development environment uses TypeScript 5.8.3 and mock external packages; the actual dependency lockfile compiler and live WhatsApp adapter must be checked locally.
- Very complex chained generic command trees may hit TS2589 (observed with a nested macro-configured branch followed by another sibling on a heavily composed app under TS 5.8.3). Split large trees into simpler feature groups/modules until the compiler/type-system optimization work. The tested nested and sibling examples independently preserve full inference.
- Application-wide scope is intentional in this milestone. Named models, external schema support, per-plugin private exports, managed hot reload, execution compilation, and alternative adapters remain later work.

### Synthetic benchmark reference

Node.js 22.16.0, mocked external dependencies, median of five rounds: graphs of 101 and 1,001 plugins prepared in 1.8543 ms and 4.9653 ms respectively. The shared dependency loader and initializer each ran exactly once. The managed application message path measured 0.0122 ms per message versus 0.0098 ms for standalone (half exact hits, half misses, 10,000 iterations per round, no network or reply delivery). The extra ownership checks and async lifecycle tracking add measurable cost; the execution compiler is a later optimization. Reproduce with `npm run benchmark:plugin`. Existing router benchmark averages 5.5 visits among 10,005 standalone registrations with five hears listeners.

These results are not end-to-end WhatsApp latency or production capacity claims. Declaration emission in the isolated TypeScript 5.8.3 environment produced named Yabai/YabaiPlugin exports without nested Baileys dependencies in the new fixture. Use the actual lockfile compiler locally for definitive portability verification.
