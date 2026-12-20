# Advanced command parser (v1.10.0)

Yabai separates lexical analysis, schema-aware input binding, and schema validation. Routing and subcommand matching still use literal command tokens (or the existing custom root regex). The lexer runs on the selected command's query, not on every unrelated registered command. The first schema validation hook parses the current raw query once, binds fields across all declarations, and shares the result with subsequent composed hooks. Ordinary scalar/no-special-character input uses a fast path. No shell, interpolation, command substitution or executable code is involved.

## Quick start

```ts
import { Command, t } from 'yabai'

export const search = new Command()
    .name('search')
    .arguments({ query: t.string().required() })
    .options({
        limit: t.int().default(10),
        tags: t.array(t.string().required()).default([]),
        verbose: t.boolean().default(false),
        payload: t.json(t.object({ active: t.boolean().required() }).required())
    })
    .action(({ args, options }) => JSON.stringify({
        query: args.query,
        limit: options.limit,
        tags: options.tags,
        verbose: options.verbose,
        payload: options.payload
    }))
```

Input: `!search "hello world" --limit 20 --tags nodejs typescript --tags="web dev" --no-verbose --payload={ "active": true }`

Decoded input: `query: 'hello world'`, `limit: 20`, `tags: ['nodejs','typescript','web dev']`, `verbose: false`, `payload: { active: true }`. Structured schema values are validated by the existing schema engine.

## Grammar and flags

- Whitespace separates tokens outside quoted or structured groups. Double and single quotes may begin a token or an inline flag value (`--name="Ada Lovelace"`). Empty quotes are an actual empty string. Apostrophes inside words such as `don't` stay literal. Arbitrary shell-style concatenation of quoted fragments inside a bare word is not supported.
- In quoted strings, the matching escaped quote and escaped backslash are decoded; other backslash sequences are preserved. In bare tokens, backslash escapes whitespace, quotes, backslash, `-`, `{`, and `[`. Unknown escapes remain literal (useful for regexes and paths). A dangling escape is a syntax error in schema-validated commands.
- Balanced `{...}` and `[...]` groups beginning a token or inline flag value retain their original JSON text, including spaces and escaped quotes. The lexer checks delimiters, not JSON validity. Use `t.json(inner)` for actual JSON decoding and validation. Quoted or escaped leading characters make a token literal, not a flag.
- Long flags accept `--name=value` and `--name value`. Short aliases accept `-n value` and `-n=value`; exact multi-character aliases take precedence over short clusters such as `-vn`. Only booleans can appear before the last member of a cluster without a value. Negative decimal/scientific numbers are not interpreted as flags.
- Native boolean flags support bare `--verbose`, explicit values such as `--verbose=false`, and negation `--no-verbose`. An exact declared `no-verbose` flag/alias wins over the negation convention. Negation cannot take a value. A bare boolean may consume a following unquoted boolean word; quoted words stay positional (use `--verbose="false"` to pass a quoted explicit value). Wrapped boolean schemas continue to require explicit input.
- Repeated scalar flags use the last value by default. Native array flags consume one or more consecutive non-flag tokens up to the next flag or `--`; repeated occurrences append. `--tags=value` always consumes exactly one element. Collection flags require a value when present. A missing array still follows its schema presence/default policy. Put ordinary positional arguments before greedy array flags or use `--` to separate them. A JSON array token is a single element of an array flag, not automatically unpacked; use `t.json(t.array(...))` for JSON-array input. For structured array elements use e.g. `t.array(t.json(inner))`.
- An unquoted `--` ends option recognition, but does not disable the lexer itself. Quote a literal flag-like token or escape its leading dash. Unknown/unsafe flags and missing values produce structured errors. Flag parsing reports at most 256 issues; short clusters are limited to 64 characters.

## Positional and named arguments

```ts
new Command().name('sum')
    .arguments({ numbers: t.variadic(t.int().required()).required() })
    .action(({ args }) => String(args.numbers.reduce((a, b) => a + b, 0)))
// !sum 10 20 -5 => 25

new Command().name('say')
    .arguments({ target: t.string().required(), message: t.rest().required() })
    .action(({ args }) => `${args.target}: ${args.message}`)
// !say alice "hello world" -- -test => alice: hello world -test
```

`t.variadic(item)` is an alias of `t.array(item)` with the same standalone schema type. A direct array schema in positional declarations consumes all remaining positional tokens; `t.rest()` consumes the remaining decoded tokens as a string joined by one space (it does not preserve exact source whitespace). Both must be the final positional declaration across composed, inherited and macro-generated schema groups. This is checked at declaration time, not by the TypeScript type system. Rest schemas are positional-only. No tokens means `undefined`, so `.required()`, `.optional()` or `.default([])`/`.default('')` decide the result. Wrapped array/rest schemas do not automatically become greedy; use direct native schemas or JSON encoding.

Use `--arg.field=value` or `--arg.field value` to bind a declared positional field by name without conflicting with ordinary `--field` options. Named fields reserve their own slots; remaining positional tokens fill unnamed fields in declaration order. Named scalar repetitions are errors; named arrays accumulate like option arrays. To supply a multiword named rest value, quote it. Excess positional tokens remain available through the array portion of `ctx.args` unless strict mode is enabled. Validated named values are attached to that same array, as before.

## Configurable parser policies

```ts
new Command()
    .parser({
        duplicateScalars: 'error',
        arrayValues: 'single',
        rejectExtraArguments: true
    })
    .arguments({ query: t.string().required() })
    .options({ tags: t.array(t.string().required()).default([]) })
```

`duplicateScalars` defaults to `'last'`, `arrayValues` to `'greedy'`, and `rejectExtraArguments` to `false`. The `'single'` mode consumes a single value for each array-flag occurrence; repeats still append. Policy is a normal declaration: `.parser()` merges supplied fields, `.use()` composes it, and `.as('scoped' | 'global')` exports it through scope snapshots. Managed applications can declare a policy via `app.extend(seed => seed.parser(...))` or a plugin extension. Exported declarations must precede mounting. This is an input policy, not an authorization policy; child/receiving declarations may override it. Policy is used only when command schemas trigger validation, not for raw commands with no argument or option schemas. A raw command can explicitly call the standalone lexer/parser.

## Public parser helpers and diagnostics

`lexCommand(query)` returns `tokens` and `issues`. Each token has `value`, `raw`, `literal`, `start`, and `end`; offsets are UTF-16 code-unit indexes relative to the query (not the entire WhatsApp message), end-exclusive. `parseFlags(query, optionDefinitions, argumentDefinitions?, policy?)` returns `flags`, `named`, `rest`, `restTokens`, `rawTokenCount`, `errors` (legacy string messages), and structured `issues`. `bindArguments(parsed, entries, rejectExtra?)` returns `values` and `issues`. These functions do not coerce schema values or execute callbacks. `quoteCommandArgument(value)` encodes a literal argument so it survives lexical parsing.

Malformed quotes, escapes and structured delimiters have `code: 'syntax'`, a query range, and `path: ['query']` when reported as a command `ValidationError`. Flag and named argument issues include their field path where applicable. Extra positional input has an `argument` issue and range. Schema validation errors retain their existing nested field paths; source ranges are provided for parser errors, not every schema failure. The schema path has limits of 1,000,000 query code units, 10,000 tokens and 64 nested structural delimiters. Malformed schema-bearing commands fail at validation after early guards and derive; error hooks and finalizers run normally. No-schema commands preserve permissive free text and fall back to whitespace splitting if lexer syntax fails. The raw query remains available before validation; after option/named-argument removal it is normalized to remaining decoded tokens joined by spaces. Change `ctx.query`, not `ctx.args`, in a derive hook if intentionally rewriting input before parsing.

Redirects with `{ args: ['a b', '--literal'] }` encode literal values rather than flattening them into a flag-bearing string. `{ query: '...' }` is authoritative if both query and args are supplied. The target command still runs its own authorization and validation. Quoted subcommand names are treated as query input rather than matching literal child names.

## Verification

- 118 original runtime tests and 16 new parser tests passed against transpiled source with external dependency mocks (134 total). Includes 500 deterministic literal round-trip cases, managed plugins, inherited policies, macros, JSON, error lifecycle and redirect safety.
- Build, type assertions and declaration emission using TypeScript 5.8.3 each report the same 46 dependency-related diagnostics as v1.9.0, ignoring line/column offsets. The new exported parser fixture emitted named types. This is not a clean full build; `npm ci --offline --ignore-scripts` fails on uncached `xtend@4.0.2`. Full local TypeScript 7 build and live WhatsApp integration remain release gates.
- Node 22.16.0, median of five rounds of 30,000 operations: simple lexer 0.438 us, structured lexer 3.333 us, simple flags + binding 2.149 us, structured flags + binding 9.323 us. Parser-only synthetic benchmarks, no schema validation/network. Indexed router measured 0.0096 ms/message at 10,005 commands with 5.5 average visits; timings vary by environment.

Run `npm run build`, `npm run test:types`, `npm run test:declarations`, `npm test`, `npm run benchmark:parser`, and `npm run benchmark:router` before tagging.

Next milestone: v1.11.0 execution compiler. The parser remains independent of schema coercion and can be reused from compiled execution plans; parsing definitions/alias plans can be precomputed in that phase.
