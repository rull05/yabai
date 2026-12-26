# v1.3.0 — schema and validation engine

This development release intentionally changes some v1.2.0 validation semantics. It focuses on the `t` object and its command integration, not the entire planned advanced type system. There are no new dependencies.

## Example

```ts
import { Command, t, type InferOption } from 'yabai'

const limit = t.int().min(1).max(100).default(10)
type Limit = InferOption<typeof limit> // number

const search = new Command()
    .name('search')
    .options({
        limit,
        mode: t.literal('fast', 'accurate').default('fast'),
        verbose: t.boolean().alias('v').default(false),
        target: t.user(),
    })
    .arguments({ query: t.string().trim().nonempty().required() })
    .action(ctx => {
        const { limit, mode, verbose, target } = ctx.options
        return `${ctx.args.query}: ${limit}/${mode}/${verbose}/${target?.lid ?? target?.jid ?? 'none'}`
    })
```

## Schema API

The `t` factory and the concrete schemas returned by it are frozen. Fluent methods return a **new** schema; keep the returned value. Concrete constructors are private in TypeScript; use `t` or the static `create` methods. Metadata is frozen and read-only. Rules are held by the schema, not captured in a mutable compiled-validator cache. Regular expressions are copied and their `lastIndex` is reset before each match. Literal lookup uses an internally captured Set.

| Builder | Accepted present input | Output |
| --- | --- | --- |
| `t.string()` | string, including empty string | string |
| `t.int()` | safe integer number or signed decimal integer text | number |
| `t.float()` / `t.number()` | finite number or signed decimal text, including exponent | number |
| `t.boolean()` | boolean, numeric 0/1, case-insensitive true/false, yes/no, on/off, 1/0 | boolean |
| `t.literal(...strings)` | exact member of a nonempty list of string literals | literal union |
| `t.url(config?)` | absolute URL text | trimmed string, or URI-encoded string if configured |
| `t.user()` | explicit `@digits` matching an actual mention ID or phone alias | group or private sender |

Common modifiers:

- `.required()` rejects missing input; `.optional()` allows it; `.default(value)` supplies a default only for `undefined`. These are mutually exclusive states: the last presence modifier wins. Default values are validated on use, including any subsequent constraints. They are typed as the base output value (not a coercion string). User schemas do not allow arbitrary defaults.
- `.refine(predicate, message?)` synchronously checks the decoded value, including defaults. The predicate must return `true` to accept the value; exceptions from programmer code propagate unless they are `ValidationError`. No async refinement support.
- `.error(mapMessage)` customizes issue messages; `.alias(name)` provides one CLI alias, `.description(text)` provides metadata.
- Strings support `.min(n)`, `.max(n)`, `.length(n)`, `.nonempty()`, `.trim()`, `.pattern(regexp, message?)`. Length counts JS UTF-16 code units. Trim occurs before length and refinement checks. Required does not imply nonempty; use `.nonempty()` when necessary.
- Integers and floats support `.min(n)` / `.max(n)` with finite bounds, safe integers for integer bounds. Negative numbers are valid unless prohibited by a constraint. Floats use JavaScript number precision, not decimal arbitrary precision. Nondecimal strings, overflow, NaN and Infinity are rejected.
- URLs support `.protocols([...])`, `.min(n)`, `.max(n)` and `{ pattern, encode, allowCredentials }` factory configuration. Default protocols are HTTP and HTTPS; URL credentials, malformed HTTP authorities and interior whitespace/control characters are rejected by default. `encode: true` applies `encodeURIComponent` to the full URL; it is not URL canonicalization. The default URL validator is not an SSRF defense: applications fetching user-supplied URLs must implement destination/network policies separately.
- `t.user().fromContext()` opts in to resolving a missing value from the first mention or quoted sender. Explicit invalid input never silently falls back. In group messages non-participants may be represented by `PrivateSender`, so a user schema deliberately returns the sender union regardless of command scope. Direct parsing of a present user requires `{ context: { mentions, quoted } }`.

## Standalone validation

```ts
import { t, validateOption } from 'yabai'

const schema = t.int().min(1).required()
const result = schema.safeParse('12')
if (result.success) {
    console.log(result.value) // 12; number
} else {
    console.log(result.errors) // nonempty array of structured issues
}

schema.parse('12') // 12; throws ValidationError on failure
schema.validate('12') // same result contract as safeParse
validateOption(schema, '12') // same result; optional third { context } parameter
```

`ValidOption<T>` is a discriminated union: success has a value (which can be undefined for optional schemas) and an empty errors array; failure has a nonempty errors array and no usable value. `ValidationError.errors` contains `{ code, message, path }` issues. Command argument and option errors include paths such as `['args', 'query']` and `['options', 'limit']`; flag syntax errors use `['options']`. Field errors aggregate within a registration group; separate hook groups still execute in order and stop on the first failing group.

## Command integration and migration

- All declared fields, including missing/defaulted flags, now use the same validation path. Optional values are present as `undefined` on the named context fields. Positional raw strings remain available by numeric index on `ctx.args` as before.
- Replace any discarded mutation such as `schema.required()` with `schema = schema.required()` (or assign a new constant). Changing a base schema cannot alter a previously registered one.
- `t.boolean()` without input now returns `undefined`, not `false`. Use `.default(false)` to express a switch default. Bare boolean flags still become true. `--verbose=` is explicit empty input and is invalid; use `--verbose=false` to disable. A recognized boolean word following a flag is consumed as its value.
- `t.string().required()` accepts `''`; use `.nonempty()`. `null` is not a missing value. Defaults no longer bypass validation. `required()` clears an earlier default; `optional()` clears required and default states.
- `validateOption` now has one signature, `(schema, rawValue, { context }?)`. Replace legacy positional context/flag overloads. `.validate()` returns a discriminated result with structured issues instead of an array of Error objects. `ValidationError` constructor now accepts `(message, issues?)`.
- Use `t` schemas with `.arguments()` and `.options()`. Arbitrary `{ parse }` objects are no longer accepted. Custom structural `Option<T, P>` implementations must honor their declared presence/output and `validate` result contract. Built-in constructors and metadata should not be altered manually. Direct mutation of `command.meta.arguments/options` is not a supported registration path; use the fluent API to keep hooks and metadata consistent.
- Duplicate schema keys are rejected in chained declarations at compile time and checked at runtime, including during composition. Aliases may not collide with another field or alias. Positional names must not shadow array properties (such as `length` or `push`); unsafe prototype keys are rejected.
- Flags accept `--name=value`, `--name value`, `-n=value`, grouped boolean aliases and negative decimal values including `-.5`. Missing non-boolean flag values now produce a parsing error rather than a synthetic `true`. Repeated flags retain last-value-wins semantics. The original v1.3.0 tokenizer has since been replaced by the [v1.10.0 lexer and parser](PARSER.md); structured schemas were introduced in [v1.9.0](MODELS.md). Use `--` to terminate flags and `--name=-text` for a dash-leading string value.

## Verification

Run the full suite with the lockfile dependencies installed:

```sh
npm ci --ignore-scripts
npm run build
npm run test:types
npm test
npm run benchmark:router
```

The release includes ten dependency-independent schema unit tests and five command/flag integration tests, plus compile-time assertions for inference, presence changes, literal unions, typed defaults, error result narrowing, duplicate declarations and invalid API usage. The ten pure schema tests passed without dependency mocks after transpilation. All 46 runtime tests (including the 31 existing tests) passed using actual transpiled source and external-service mocks on Node 22.16.0. The existing router differential test covers 170 cases. Transpilation of all 51 source files produced zero diagnostics. A targeted TypeScript 5.8.3 project check produced no diagnostics in the new type assertions or changed schema/validation modules; the overall check remained unsuccessful due to unavailable dependency declarations and existing diagnostics. Offline `npm ci` was blocked by the uncached `xtend` tarball. The lockfile's compiler, full build, and live WhatsApp integration remain unverified. This release does not claim a measured validator speedup.
