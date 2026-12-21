# Conversation (v1.15 development)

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
