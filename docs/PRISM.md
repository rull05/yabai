# Prism — context requirements and lazy group resolution

Prism is Yabai's opt-in context preparation engine. It is independent of the dynamic/compiled execution mode. It reduces eager group metadata requests and avoids constructing group participants, mentions, and quoted messages when an ordinary command does not need them.

```ts
const app = new Yabai({ auth })
    .usePrefix('!')
    .command('ping', seed => seed.action('pong'))
    .command('members', seed => seed.scope('group')
        .requires('groupMetadata')
        .action(({ chat }) => String(chat.participants().length)))
    .compile()
    .prism()
```

`app.useContextMode('eager')` restores the original behavior (the default). `app.contextMode` reports the current mode. Changes affect subsequent incoming messages; they do not cancel in-flight dispatches or clear the metadata cache.

## Requirements and inference

- `command.requires('groupMetadata')` explicitly requests full context. It is additive and inherited by all descendants, even across local visibility; composing an extension with this requirement also imports it.
- `command.requires('basic')` explicitly opts the command's own actions into a restricted basic-context contract. It never overrides an explicit or inherited metadata requirement, guards, schemas, hooks, wrappers, finalizers, or rate policies. Basic declarations do not propagate through `.use()` or mounting.
- Without explicit requirements, framework-created constant string actions (`.action('pong')`) and parameterless arrow functions returning plain unescaped string literals (`.action(() => 'pong')`) can run without group metadata. Unknown, native, bound, proxied, or more complex functions conservatively require full context. The source analyzer does not execute source code; it uses `Function.prototype.toString` and a deliberately small grammar. Callback identity is weakly cached. It is not a general JavaScript parser.
- All schema-bearing commands and commands with lifecycle callbacks retain full context, including validators or guards that might not actually use metadata. Ancestor guard and quota declarations are checked live. Direct handler replacement is considered at the next execution; no stale inference from the execution compiler can skip hydration.
- Message event listeners and custom message emitters retain eager construction and event-before-routing semantics. Hears hooks and custom command dispatch implementations are conservatively hydrated. Private messages retain the existing path.

`command.getContextRequirements()` returns frozen metadata (`requirement` and `reason`) based on current declarations. It describes the command, not whether a specific message has metadata available; eager mode and event listeners may prepare additional context. Both execution engines pass through the same live hydration boundary before running protected stages.

Macros can add a full-context requirement transactionally, e.g. `.macro({ full: () => ({ requires: 'groupMetadata' as const }) })`. Macro expansion cannot declare `basic`, since a reusable extension must not downgrade unrelated actions. Application-wide requirements can be supplied through `.extend(seed => seed.requires('groupMetadata'))` on an application or plugin.

## Basic context contract

Basic group contexts preserve ordinary scalar message fields (`kind`, `text`, `key`, `message`, `msg`, `type`, `mimetype`, `isViewonce`), command fields (`query`, `args`, `used`, `match`), state, decorators, and reply/send operations. `isGroup()` and `isPrivate()` work without group metadata. Use `key.remoteJid` for the raw chat identity, rather than assuming participant identity normalization.

When a group message is not hydrated, `chat`, `sender`, `mentions`, and `quoted` are unavailable. Reading one throws `ContextUnavailableError` (`code: 'CONTEXT_UNAVAILABLE'`), never a fabricated role or empty participants array. Full context retains its existing synchronous properties and real GroupChat/GroupSender instances. A command with a basic declaration may nevertheless receive full context in eager mode or when the message has already been hydrated. Its static context type intentionally remains unchanged; `basic` is a runtime contract, not a narrowing of the fluent type system. Do not rely on unavailable properties from an explicitly basic callback. Returned group messages from a basic `send()`/`reply()` may also be unhydrated. Methods such as `serialize()` that access metadata-dependent fields require full context.

```ts
new Command().name('echo').requires('basic')
    .action(({ query }) => query)
```

No automatic retry runs an action again if a basic declaration was incorrect. This prevents duplicated side effects. Declare full metadata instead. Redirect targets independently evaluate their requirements and hydrate before running protected stages. Deferred clones preserve their original raw message hydration state; only one full group-field snapshot is constructed per incoming envelope as needed, without constructing a second message. Metadata requests across concurrent messages use the existing group resolver's in-flight deduplication. Missing metadata retains the existing fail-closed behavior for full-context commands; a basic candidate may still respond without it. No new persistent metadata cache is introduced.

## Limitations and benchmarks

Prism is conservative and opt-in. It does not infer arbitrary property access or indirect function calls, does not fetch metadata synchronously from property getters, and does not yet hydrate individual participant/quoted/mention fields independently after full context is requested. A full hydration still prepares all group-dependent fields together. Group metadata freshness and failure cooldown follow the existing resolver/cache policies. There is no automatic callback replay.

Run `npm run benchmark:prism` to compare synthetic cold- and warm-cache group dispatch with the compiled executor in both modes. Cold-cache rounds deliberately delete the group entry before each message; warm rounds prepopulate it. The benchmark validates reply and metadata request counts. Real WhatsApp network latency is excluded. Unmatched and constant commands can avoid all cold-cache metadata fetches; commands requiring full context incur additional deferred construction overhead. Prefer eager mode for metadata-heavy workloads until further optimization and real integration testing.
