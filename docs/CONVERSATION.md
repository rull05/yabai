# Conversation (v1.15.x)

A conversation belongs to **one command execution in one app**, not to the whole group. Use a local variable for typed intermediate results, or `conversation.state` for a mutable, execution-local record.

```ts
app.command('register', seed => seed.action(async ({ conversation }) => {
    const name = await conversation.ask('What is your name?', t.string().min(3).required())
    const age = await conversation.ask('How old are you?', t.int().min(1).required())
    const confirmation = await conversation.ask(
        'Save your registration? Reply yes or cancel.',
        t.string().required(),
        { filter: text => text === 'yes' || text === 'cancel' },
    )
    if (confirmation === 'cancel') {
        conversation.cancel()
        return 'Registration cancelled.'
    }
    return `Registered: ${name}, age ${age}.`
}))
```

## Delivery and ownership

- The first wait reserves the canonical chat/sender pair until execution finishes or the handle is cancelled. Another execution cannot take over the pair, including between questions. Device-qualified identities are normalized; a supplied phone-number alias is preferred. The framework does not guess a mapping when an alias is absent.
- A wait is registered before its prompt is sent. The first eligible, non-empty answer with a message ID wins, even if the send is still pending. Self messages, protocol edits, missing identities and other senders cannot answer. A failed send or invalid schema rejects the step; retry explicitly if desired.
- Replies are collected **before** routing, metadata hydration and scheduler admission. A consumed answer is not a command or a legacy message event. A synchronous, side-effect-free filter may decline a reply and allow normal routing, including commands. There is no global cancellation keyword. Accepted message IDs are remembered per app in a bounded FIFO of 4,096; this is not durable exactly-once delivery.
- In a transport batch, later eligible replies can satisfy a blocked earlier handler. Nonconsumed commands keep their normal order. Existing button/list selection IDs supported by the message text extractor can be collected as text; this API does not send interactive widgets.
- For a protected step, pass `{ authorize: () => checkCurrentAccess(...) }`. Only a literal `true` after validation allows continuation. Read live policy data; command-entry authorization is not rerun automatically. Perform authorization and the write atomically in your own service when required.

## Limits and diagnostics

Each app admits 1,024 active sessions, one pending wait per session. Default timeout: 60 seconds; explicit timeout: 1–300,000 ms. Waits observe the command signal. Shutdown cancels waits before draining the scheduler. Sessions, waiters and state are process-local: restarting does not resume JavaScript continuations.

Await each step. An awaiting command keeps its scheduler slot. Timeouts cannot interrupt arbitrary running validators, sends or authorization callbacks; use bounded operations there. Independent collectors prevent reply deadlock, but long conversations can still delay other commands. `getConversationStats()` returns counts only, and the `conversation` trace stage reports timing/status, not identifiers or answers.

## Events and migration

Existing `message` listeners retain their full message context for ordinary messages. The Baileys adapter also emits typed `reaction` (chat ID, target message ID, emoji; empty text for removal), `group.join` and `group.leave` (chat ID and participant IDs). Notifications do not authorize transitions. Reactions never satisfy ordinary text waits. To accept a reaction on a **known message ID** in this chat:

```ts
const vote = await conversation.waitForReaction(pollMessageId, {
    filter: emoji => emoji === '👍' || emoji === '👎',
    timeout: 30_000,
})
```

Register the wait before asking the user to react; earlier reactions are not replayed. Only a non-empty reaction from the session owner to that target is eligible. Removing an emoji does not count. Baileys can report one reaction in both a message upsert and a reaction notification: the reaction's envelope ID prevents double counting within the normal deduplication window. The public reaction notification still fires for observers. Adapters without reaction ingress cannot complete a reaction wait; use a text alternative there.

Rename any decorator or derived field named `conversation`; it is now reserved. The optional MongoDB adapter requires a patched 7.10.1-or-newer 7.x driver. Run `npm run benchmark:conversation` to exercise saturation and cleanup with synthetic group traffic.


## Restart-resumable workflows

Live `ask()` continuations are still ephemeral. For persistence, use explicit state transitions in separate command invocations; see [registration example](../examples/conversation/registration.mjs). A workflow does not hold a scheduler slot between messages.

```ts
import { SqliteConversationStore } from 'yabai'

const store = await SqliteConversationStore.open({
    path: process.env.CONVERSATION_DB ?? './data/registration.sqlite',
    createDirectory: true,
})
app.useConversationStore(store, 'my-bot')
// Register the application commands before run().
// After awaited app.stop(), call store.close().
```

Within a command, `conversation.workflow('registration:v1')` binds the store to the original inbound chat, sender and message ID, not fields modified by handlers. `read()` returns a snapshot or null; `advance(snapshot?.revision ?? null, { step, data }, options)` atomically compares the expected revision and commits serializable JSON state. A null next state completes a workflow. Results are `applied`, `conflict` or `duplicate`; handle each explicitly. Optional `authorize` must return literal true before committing. External side effects and store writes are not a single transaction.

The caller selects the exact database filename and directory; no `conversation.db` is created automatically. Relative paths resolve from the process working directory. `createDirectory: true` creates missing parents; omit it to require an existing directory. The original `open(path, capacity?)` form remains available.

Memory storage is the default; SQLite uses the real Node `node:sqlite` module (requires a Node version providing it). The caller owns the database connection. Both stores default to a capacity of 1,024 records including completion receipts; replay history retains the last 64 successful transition IDs per key until expiry. Default transition TTL is 15 minutes. Data is bounded to 64 KiB per state and must be plain JSON. SQLite uses synchronous transactions and can block the event loop; benchmark contention before deployment. Neither store provides unlimited replay protection or exactly-once external delivery. Protect database files and select an appropriate retention policy.

### Identity rejection and Prism

A basic action can validate captured workflow identity without hydrating group metadata. Invalid or missing ownership and missing message IDs are rejected before accessing storage. Declaring `.onError()` (or other full-context lifecycle features) requires full group context even when `.requires('basic')` is present. Failed group hydration occurs before the command error lifecycle: dispatch logs the failure, and the action and its error hook do not run. Do not weaken this behavior to accommodate malformed inbound messages. To test the basic workflow validation boundary, catch the expected error inside a basic action; separately test that failed full-context hydration cannot reach the store.

### v1.15.1 correction

The v1.15.0 tag is retained. The patch updates release metadata, aligns the registration test with the existing prompt, and tests identity rejection and hydration failure separately in both execution modes. No runtime authorization, storage or Prism behavior is changed. The supplied report had 210/212 passing tests with installed dependencies and zero known audit findings. The corrected candidate passed 215/215 tests with mocked external dependencies and real Node 22.16.0 SQLite. Full installed-dependency verification and a fresh audit remain release gates.
