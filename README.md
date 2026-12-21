<p align="center">
  <img src="https://i.ibb.co.com/b5MT4v4m/20260802-140031.png" alt="Yabai" width="50%">
</p>

# Yabai

Yabai is a type-safe, composable TypeScript framework for building WhatsApp applications on top of Baileys. It supports declarative command policies, schemas, macros, scoped context, and application plugins.

## Features

- Simple bot lifecycle with `run()` and `stop()`
- Message event handling via `onMessage()`
- Command registration and loading from folders
- Group and private chat helpers
- Pairing support for WhatsApp authentication
- Flexible auth integration with Baileys auth states

## Installation

```bash
npm install github:rull05/yabai baileys
```

If you are using the example auth helpers, you may also want the Baileys auth state utilities.

## Quick Start

```ts
import { Yabai } from 'yabai'
import { useMultiFileAuthState } from 'baileys'

const auth = await useMultiFileAuthState('auth_info')

new Yabai({ auth })
  .usePairing({
    number: '628123xxxxx',
    onCode(code) {
      console.log('Pairing code:', code)
    },
  })
  .onMessage(async (message) => {
    if (message.text === 'ping') {
      await message.reply('pong')
    }
  })
  .run()
```

## Advanced command parser (v1.10.0)

```ts
import { Command, t } from 'yabai'

const search = new Command().name('search')
    .arguments({ query: t.string().required() })
    .options({
        limit: t.int().default(10),
        tags: t.array(t.string().required()).default([]),
        verbose: t.boolean().default(false)
    })
    .action(({ args, options }) => JSON.stringify({ query: args.query, ...options }))
```

Input: `!search "hello world" --limit 20 --tags nodejs typescript --no-verbose`.

The lexer supports quoted/escaped tokens, balanced JSON, array/repeated flags, named positional fields, variadics and rest schemas, and source-aware errors. Use `.parser()` to select strict policies. See [Advanced command parser](docs/PARSER.md).

## Named models and advanced schemas (v1.9.0)

Register immutable reusable schemas with `.model()` on commands, plugins or managed applications, and reference them by name in `.arguments()` / `.options()`. The `t` object now supports structured validation, transformations, async refinements and Standard Schema v1 interoperability.

```ts
const models = new YabaiPlugin({ name: 'models' })
    .model({ limit: t.int().min(1).max(100).default(10) })

app.use(models).command('search', seed => seed
    .options({ limit: 'limit' })
    .action(({ options }) => `Limit: ${options.limit}`))
```

See [Models and advanced schemas](docs/MODELS.md) for the complete API, input/output inference, and schema limitations. Use `t.json()` for structured JSON command tokens; v1.10.0 supports whitespace inside balanced JSON.

## Typed application plugins (v1.8.0)

```ts
import { Yabai, YabaiPlugin } from 'yabai'
import { useMultiFileAuthState } from 'baileys'

const auth = await useMultiFileAuthState('auth_info')
const analytics = new YabaiPlugin({ name: 'analytics' })
  .state('requests', 0)
  .onStart(() => { console.log('Analytics ready') })
  .command('count', seed => seed.action(({ store }) => String(++store.requests)))

const app = new Yabai({ auth })
  .use(analytics)
  .usePrefix('!')
  .command('ping', seed => seed.action(() => 'pong'))

await app.run()
```

Plugins support typed context accumulation, asynchronous dependencies, deduplicated initialization, startup rollback and reverse-order shutdown. See [Application Plugins](docs/PLUGINS.md) for the managed application API, lifecycle rules, and migration. Use `app.command` and `app.group` with plugins; standalone registration remains a separate mode.

## Registering Commands

You can register commands manually or load them from a folder.

```ts
import "dotenv/config.js"
import { Yabai, Command } from 'yabai'
import { useMultiFileAuthState } from 'baileys'
import path from "node:path"

const auth = await useMultiFileAuthState('auth_info')

const bot = new Yabai({ auth })
  .withOptions({ prefix: '!' })
  .usePairing({
    number: process.env.BOT_NUMBER!,
    onCode(code) {
      console.log('Pairing code:', code)
    }
  })

const sayCommand = new Command()
  .name('say')
  .description('Replies with the same message')
  .action(async (ctx) => {
    ctx.reply(ctx.text)
  })

bot.register(sayCommand)

// See examples/command-register for more detail
const commandsDir = path.join(import.meta.dirname, 'commands')
await bot.loadCommandsFrom(commandsDir) 

bot.run()
```



## Example Project

A basic example is included in the repository under the examples folder.

```bash
npm run example:basic
npm run example:command-register
```

## Build

```bash
npm run build
```

## Notes

Yabai currently runs on Baileys. Its long-term goal is a type-safe, composable WhatsApp application framework, inspired by ElysiaJS, with specialized execution plans and a transport-independent core. See the [development roadmap and recommended project organization](docs/ROADMAP.md).

## Development and tests

Run `npm test` to build and execute the regression suite. See [foundation improvements](docs/IMPROVEMENTS.md) for behavior changes and verification details.

Command dispatch uses an indexed router for ordinary names and aliases, with a compatibility fallback for hears hooks and custom matchers. See [routing documentation](docs/ROUTER.md) for details and benchmarks.

The v1.2 execution engine separates matching, context construction, validation and lifecycle execution from the fluent builder. See [execution architecture](docs/EXECUTION.md) for internal boundaries and verification.

### Schema validation (v1.3)

The `t` builders are immutable and infer optional, required, and defaulted values precisely. See [schema documentation and migration notes](docs/SCHEMAS.md) for the deliberately changed validation behavior and full builder API.

```ts
const count = t.int().min(1).max(100).default(10)
const result = count.safeParse('25')
if (result.success) console.log(result.value) // 25
```

Run `npm run test:types` for compile-time regression checks.

### Typed command context (v1.4)

```ts
const counter = new Command()
  .name('counter')
  .state('count', 0)
  .options({ increment: t.int().default(1) })
  .action(ctx => {
    ctx.store.count += ctx.options.increment
    return `Count: ${ctx.store.count}`
  })
```

See [command type system and migration notes](docs/COMMAND-TYPES.md) for state, lifecycle inference, composition, collision checks, scope and redirect behavior.


### Lifecycle and authorization (v1.5)

```ts
import { Command, stop } from 'yabai'

const protectedCommand = new Command()
  .name('admin')
  .scope('group')
  .guard(({ sender }) => sender.isAdmin() || stop('Permission denied'))
  .cooldown({ duration: 5000, scope: 'sender', response: 'Please wait' })
  .action(() => 'Authorized')
  .onFinally((_, outcome) => { console.log(outcome.kind) })
```

See [lifecycle and authorization](docs/LIFECYCLE.md) for the new guards, control results, rate policies, finalizers, redirect safety, migration notes and verification limitations.

### Scoped lifecycle and command groups (v1.6)

```ts
const admin = new Command().name('admin').scope('group').as('global')
    .guard(({ sender }) => sender.isAdmin())
    .state('requests', 0)
    .mount(child => child.name('info').action(({ store }) => String(++store.requests)))

bot.register(admin)
```

`as('local' | 'scoped' | 'global')` controls ordinary declaration inheritance within a command tree, independently of message scope. Early security policies always apply to descendants. See [scoped composition and groups](docs/SCOPE.md) for visibility, shared state, group registration, migration and verification details. Reproduce the nested execution benchmark with `npm run benchmark:scope`.

### Typed macros (v1.7)

Register reusable declarations with `.macro()`, compose them with `.use()`, and select them with `.configure()` before mounting children. Macro expansion happens once during construction and preserves the ordinary execution pipeline.

```ts
const policies = new Command().scope('group').macro({
    adminOnly: (enabled: boolean) => ({ guard: ({ sender }) => !enabled || sender.isAdmin() }),
    cooldown: (duration: number) => ({ cooldown: { duration, scope: 'sender' } }),
})

const admin = new Command().name('admin').use(policies)
    .configure({ adminOnly: true, cooldown: 5000 })
    .action('Authorized')
```

See [macro declarations, typed nested configuration and limitations](docs/MACROS.md). Run `npm run benchmark:macro` to compare direct and macro-configured workloads.

### Execution compiler (v1.11)

Enable reusable closure-based execution plans with `app.compile()`. Use `app.useExecutionMode('dynamic')` to return to the reference interpreter. See [execution compiler](docs/COMPILER.md) for invalidation, action wrappers, differential tests and benchmarks.

### Prism (optional group context optimization)

Use `app.prism()` to defer group metadata until a command needs full context. Constant replies and unmatched group messages can avoid metadata requests, while security policies and unknown callbacks retain full context. See [Prism](docs/PRISM.md) for the explicit requirement API, fallback behavior, and benchmarks.

### Trace (v1.13.0)

Enable structured, sampled lifecycle diagnostics independently of the compiler and Prism:

```ts
app.trace(trace => trace
    .onSpan(event => { console.log(event.stage, event.duration) })
    .onSlowCommand(100, event => { console.warn(event.name, event.duration) }),
    { sampleRate: 0.01 })
```

See [Trace documentation](docs/TRACE.md) for span categories, privacy, sampling, observer limits and telemetry integration.

### Scheduler (v1.14.0)

```ts
app.scheduler({ limit: 32, maxQueue: 256, shutdown: 'drain' })
    .command('work', seed => seed
        .concurrency({ limit: 2, scope: 'chat', maxQueue: 10 })
        .timeout(30_000)
        .action(async ({ signal }) => {
            signal.throwIfAborted()
            return 'done'
        }))
```

Opt into bounded matched-command execution, per-policy FIFO admission, cooperative deadlines and graceful shutdown. See [Scheduler](docs/SCHEDULER.md) for policy inheritance, cancellation, overload behavior and limitations.

For multi-message registration and confirmation flows in the development version, see [Conversation](docs/CONVERSATION.md).

## Manifest (v1.16.0)

Inspect application declarations without starting the transport:

```ts
const manifest = await app.getManifest()
console.log(await app.getHelp({ scope: 'group' }))
```

Use `yabai manifest --app dist/app.js`, `yabai inspect --input manifest.json`, `yabai doctor`, `yabai help`, `yabai benchmark` and `yabai init my-bot --template modular` after building/installing the package. See [Manifest and developer tooling](docs/MANIFEST.md) for trusted inspection boundaries, four project templates, local tarball usage and release gates. The standalone `create-yabai` initializer source is not yet published.

## Transport — Standalone Baileys Adapter (v1.17.6 development)

Existing native Baileys applications continue using `import { Yabai } from 'yabai'` and `new Yabai({ auth })`. For a normalized adapter, use `import { Yabai, type TransportAdapter } from 'yabai/core'` and `new Yabai({ transport: adapter })`. The portable source and declaration graph now uses Yabai-owned WhatsApp types instead of importing Baileys. Use `app.connection` (the old `app.baileys` alias is deprecated), and `getBaileysSocket(app)` from `yabai/baileys` only for native-specific code. The normalized bridge supports text, collectors, reactions, quotes and selections. Media transfer, sending button/list choices, message mutations, forwarding and group administration are optional adapter capabilities. The [standalone Baileys adapter](packages/adapter-baileys/README.md) uses the normalized contract without loading the legacy codec. The legacy entry is still available. Yabai stays WhatsApp-focused; additional WhatsApp libraries are future adapters. See [Transport](docs/TRANSPORT.md) for migration notes, security assumptions and release gates. Run `npm run test:core` and `npm run test:transport-package` to verify portable source and consumer types.

For credential-free application tests, use the [memory adapter](packages/adapter-memory/README.md). Its package and transport conformance checks run with `npm run test:adapter-sdk`.

For the opt-in normalized Baileys path and supported operations, see the [Baileys transport setup](docs/TRANSPORT.md#opt-in-normalized-baileys).
