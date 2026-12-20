# Named models and advanced schemas (v1.9.0)

Yabai's schema system is now usable independently of WhatsApp and through standalone or managed commands. Native schemas are immutable builders; the registry resolves names at declaration time, before dispatch. No new dependency is required.

## Named models

```ts
import { Command, Yabai, YabaiPlugin, t } from 'yabai'

const models = new YabaiPlugin({ name: 'models' })
    .model({
        username: t.string().trim().min(3).required(),
        limit: t.int().min(1).max(100).default(10),
        tags: t.json(t.array(t.string().required())).default('[]'),
    })

const app = new Yabai({ auth })
    .use(models)
    .usePrefix('!')
    .command('search', seed => seed
        .arguments({ username: 'username' })
        .options({ limit: 'limit', tags: 'tags' })
        .action(({ args, options }) => {
            // username: string; limit: number; tags: string[]
            return `${args.username}: ${options.limit}, ${options.tags.join(', ')}`
        }))
```

Input: `!search alice --limit=5 --tags=["node","typescript"]`. The current lexer splits on whitespace; JSON must be compact with no literal whitespace within a token. The full quoted/variadic grammar arrives in v1.10.0. `t.array`, `t.object`, `t.record` and `t.tuple` consume real structured JS values in standalone validation; use `t.json(inner)` when a command token contains JSON text. For defaults of `t.json`, supply JSON text (not its decoded output). It carries required presence from its inner schema; otherwise it is optional unless explicitly defaulted. Inner defaults do not automatically become outer defaults.

The same `.model({ ... })` method works on `Command`, `YabaiPlugin`, and `Yabai`. Names are exact and case sensitive; dots and hyphens are allowed after the first letter/underscore. Unknown references and duplicate names are rejected at registration (managed declarations at `prepare()`). Duplicate model names from distinct plugins are rejected even if the schema shapes match; shared plugin instances are deduplicated by the existing dependency engine. Name resolution captures the actual schema object, not a per-message registry lookup. Declared model objects are snapshotted; schemas themselves are not deep cloned. Explicit references preserve the referenced schema's alias and presence. Duplicate flag aliases still fail. For different aliases, use a reusable schema variable and derive each alias separately.

Model names follow normal visibility semantics: local stays in the current builder, scoped reaches immediate children, global reaches the full tree. The application root exports models to managed descendants. Register exported models before mounting children. Plugins must explicitly depend on other model plugins for type inference. `.use()` and `.merge()` on commands compose the registry with duplicate checks. Models are not exposed as execution-context fields.

Macros can reference models available in their declaration-time registry:

```ts
const policy = new Command()
    .model({ limit: t.int().default(10) })
    .macro({ paginated: () => ({ options: { limit: 'limit' } }) })

new Command().use(policy).configure({ paginated: true })
    .action(({ options }) => String(options.limit))
```

Macro model references resolve against the receiving builder before transactional effects commit. Macros do not define additional model registries as effects. `command.getModelNames()` and `command.getModelDescriptions()` return frozen snapshots; `describeSchema(schema)` returns kind, presence, async status, alias and description without default values or callbacks. Full recursive schema manifests are deferred to developer tooling.

## Schema catalog

| Factory | Input | Output |
| --- | --- | --- |
| `t.array(item)` | Dense array | Array of item outputs |
| `t.object(shape)` | Plain object with known own fields | Null-prototype object with decoded fields |
| `t.tuple(...items)` | Dense fixed-length array | Typed tuple |
| `t.record(value)` | Plain string-keyed record | Null-prototype record of decoded values |
| `t.union(...choices)` | Value accepted by a member | First successful member output |
| `t.intersect(...members)` | Value accepted by every member | Compatible combined outputs |
| `t.nullable(schema)` | Inner input or `null` | Inner output or `null` |
| `t.transform(schema, fn)` | Inner input | Synchronous transformed output |
| `t.transformAsync(schema, fn)` | Inner input | Awaited transformed output |
| `t.refineAsync(schema, predicate)` | Inner input | Validated inner output |
| `t.json(schema)` | JSON text | Decoded inner output |
| `t.duration()` | Nonnegative safe integer ms or integer with `ms/s/m/h/d/w` | Milliseconds |
| `t.date()` | Date instance, `YYYY-MM-DD`, or UTC ISO timestamp | Fresh Date |
| `t.custom<I,T>(decoder)` | User-defined input | User-defined output |
| `t.customAsync<I,T>(decoder)` | User-defined input | Awaited user-defined output |
| `t.standard(schema)` | Standard Schema v1 input | External schema output |

All structured factories start optional except wrappers that preserve the source presence; `json` preserves only required presence. `.required()`, `.optional()`, `.default(input)`, `.refine()`, `.refineAsync()`, `.description()`, `.alias()`, `.error()` return new structured builders. Structured defaults use raw input types and are fully validated, including transformations. Scalar factories retain their existing typed defaults. Mutable raw defaults are retained by reference, not deeply frozen; native containers create fresh decoded outputs on each parse. Custom/external outputs can retain user-owned references. Prefer immutable default inputs.

Only `undefined` represents absence. Required object fields must be supplied, defaulted/optional fields may be omitted; decoded objects always contain all declared fields, with `undefined` for absent optional fields. Structured objects reject extra keys, symbols, unsafe prototype keys, accessors and non-plain objects. Arrays/records/objects are capped at 10,000 entries per container, JSON input at 1,000,000 characters, and unions/intersections at 64 members. Sparse arrays are rejected. Nested validation issues include string path components (including array indexes), e.g. `['options', 'payload', 'items', '0', 'id']`. Union failure is reported at the union path; intersection requires all members to accept the same original input and their outputs to be compatible (equal primitives or mergeable data objects/arrays, bounded merge depth 64). Two strict object schemas with disjoint fields do not automatically form a combined input shape; define a combined `t.object` shape instead. User-defined callbacks and proxy objects are trusted program code, not a sandbox.

## Input/output inference

```ts
import { t, type InferInput, type InferOption } from 'yabai'

const value = t.transform(t.int().required(), n => `#${n}`)
type Input = InferInput<typeof value> // string | number
type Output = InferOption<typeof value> // string
value.parse('12') // '#12'
```

`InferInput` describes accepted input types before validation/coercion; `InferOption` describes successful output. Constraints such as numeric ranges are enforced at runtime. Context-derived user fallback and custom schemas are not fully representable in input types. The primitive builders and structured builders both expose `parse`, `safeParse`, `parseAsync`, and `safeParseAsync`. `validateOptionAsync` supports the common schema interface. Async structured schemas reject synchronous parsing with a TypeError before executing callbacks. Nested async members run sequentially for deterministic issues and side effects. Command validators automatically await asynchronous schemas, while existing synchronous validators use the direct validation path.

`safeParse`/`safeParseAsync` return discriminated success/failure results. `parse`/`parseAsync` throw `ValidationError` for validation failures. Unexpected errors thrown by user callbacks remain programming errors. A `custom` decoder must return the existing `ValidOption<T>` contract (nonempty issue list on failure). Use `transformAsync` or `refineAsync` for asynchronous work; do not return a Promise from a synchronous callback. Async callbacks have no automatic timeout until the scheduler milestone.

## Standard Schema interoperability

`t.standard(externalSchema)` accepts the structural Standard Schema v1 contract (`~standard.version`, `vendor`, `validate`, optional `types`). It requires no Zod, Valibot or other schema package dependency. Its async API awaits either synchronous or asynchronous external validators, normalizes issue paths, and preserves input/output types when exposed by the external schema. Command validation automatically awaits it. Standalone use `await schema.parseAsync(value)` even when the external validator is synchronous. External schemas have their own validation and trust semantics; wrapping does not enforce native object restrictions on external outputs. The tests use structural protocol fixtures, not live installed third-party schema libraries.

## Compatibility and boundaries

- Existing scalar `t` APIs and standalone/managed command modes remain supported. `SingletonBase` now includes a `models` map at the type level; manually constructed generic singleton types must include it. Normal inferred API calls require no migration.
- Wrapped booleans have a structured kind (e.g. `transform` or `nullable`) and take an explicit CLI flag value; bare boolean flags continue to work with `t.boolean()`.
- Model resolution and structured shape preparation occur once per declaration/factory. The current validator is a reusable closure-based decoder, not the future specialized execution compiler. The schema engine does not generate JavaScript or optimize arbitrary external validators.
- Repeated flags, quoted JSON with whitespace, variadic and rest arguments remain v1.10.0 work. Full recursive schema introspection, distributed controls, managed hot reload and transport abstraction remain future work.
- The full dependency tree could not be installed offline (`xtend@4.0.2` uncached). Using TypeScript 5.8.3 and mocked external dependencies, 118 runtime tests passed. Build/type/declaration checks each report the same 46 dependency-related diagnostics as v1.8.0 (ignoring line offsets). The exported model/plugin/application fixture emitted named schema types. Actual TypeScript 7 declaration portability, full build, installed external schema libraries and live WhatsApp transport need local verification.

## Synthetic benchmark

Node.js 22.16.0, median of five rounds of 10,000 iterations, three item objects with coerced integer/boolean fields and one defaulted field. No real network or reply delivery. Structured validation: 0.003948 ms/parse; compact JSON plus validation: 0.005441 ms/parse; async refinement with an immediately resolved predicate: 0.004463 ms/parse. Direct JSON-schema dispatch: 0.012240 ms/message; named-model dispatch with equivalent schema: 0.012558 ms/message. The difference is small and subject to benchmark noise; named models resolve to the same validation mechanism before execution. These are synthetic measurements, not production WhatsApp latency.

Run `npm run build`, `npm run test:types`, `npm run test:declarations`, `npm test`, `npm run benchmark:schema`, and `npm run benchmark:router` before tagging.
