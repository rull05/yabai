# Scheduler

Scheduler is an opt-in, in-process admission engine for matched command executions. To also bound pre-admission message work, enable the separate ingress gate below. It is independent of dynamic/compiled execution, and works with Prism, macros and application plugins. It does not schedule the transport, raw message events or standalone hears hooks. Context hydration and matching precede admission; scheduler settings alone are not an ingress rate limiter.

```ts
const download = new Command()
    .name('download')
    .concurrency({ limit: 3, scope: 'global', strategy: 'queue', maxQueue: 100 })
    .timeout(30_000)
    .action(async ({ signal }) => {
        const result = await fetch('https://example.com/', { signal })
        return result.statusText
    })
```

`app.scheduler({ limit: 32, maxQueue: 256, shutdown: 'cancel' })` schedules every matched command across the application. Without this call, only commands with a concurrency policy, timeout, or a scheduled ancestor execution use scheduling. The implicit pool for those commands has 256 active slots and 1024 queued entries. Unconfigured commands retain their ordinary execution path. Limits must be integers: active 1–10,000, queue 0–10,000; timeout 1–2,147,483,647 milliseconds. App configuration is allowed only while the scheduler is open and idle.

## Admission policies

- `scope: 'global'`: one bucket for this policy declaration within each app, not a universal limit across unrelated declarations.
- `scope: 'chat'`: independent chat buckets; limit 1 serializes conflicting matched executions in the same chat for this policy.
- `scope: 'sender'`: phone alias where known, otherwise sender ID. Missing identity fails closed. Chat/sender policies force Prism hydration.
- `strategy: 'queue'` (default): wait when capacity is unavailable. `maxQueue` (default 100) bounds waiting tickets per policy identity. `strategy: 'reject'` does not permit waiting when the combined admission cannot be granted immediately. The app-wide queue bound also applies.

All policy slots and the app-wide slot are acquired together, with no partial acquisition. Policies inherit through parent commands including the application root, independent of hook visibility. Composed declarations share policy identity within one app and are deduplicated for the same execution. Conflicting queued tickets retain FIFO order; nonconflicting identities can progress when capacity permits. Limits count matched executions from admission through finalization, including asynchronous callbacks and response delivery. Rejected or cancelled queued work is skipped silently before any guard, validation, rate quota or finalizer. Admission is not authorization; security checks still execute after admission, and scope and managed ownership are checked again. Quotas are not refunded for a timeout after rate admission. Policy declarations are captured at admission request; do not change scheduling declarations on live queued work without first draining.

```ts
const pool = new YabaiPlugin({ name: 'pool' })
    .extend(seed => seed.concurrency({ limit: 1, scope: 'chat' }))
const app = new Yabai({ auth }).scheduler({ limit: 32, maxQueue: 256 }).use(pool)
```

Macros support `concurrency` and `timeout` effects; expansion remains transactional. Repeated timeouts on one builder replace its local timeout; composed and ancestor deadlines use the shortest value. Scheduler policies live outside cached compiler plans, so switching engines does not reset active slots or queues.

## Deadline and cancellation contract

`ctx.signal` is a reserved readonly AbortSignal in action, derive/resolve, error and finalizer contexts. Unscheduled executions receive an independent non-aborted signal on first access. The deadline starts after admission, not during waiting, routing or hydration. At expiry the controller aborts with `ExecutionError` code `EXECUTION_TIMEOUT`. Scheduler cancellation uses `EXECUTION_CANCELLED`. The executor checks cancellation at stage/callback boundaries, skips subsequent stages, routes admitted failures through error hooks, and runs finalizers. Automatic responses after cancellation are suppressed (including error hook return values). Already-sent responses cannot be revoked. Direct `reply()`/socket calls, synchronous blocking code and application callbacks that ignore the signal are not forcibly interrupted. Always pass the signal into cancellable I/O and avoid side effects after cancellation. A finalizer that runs past a deadline may see an aborted signal even when the execution outcome was already completed; cleanup is never skipped. A permanently hung callback holds its slot indefinitely; no Promise.race trick releases capacity early.

Nested scheduled execution (including redirect) acquires separate slots. If capacity is unavailable it fails fast rather than waiting on an ancestor holding a slot. An available nested execution inherits its parent's cancellation, including when the target has no declared policy. Detached work is not a supported substitute for awaited nested execution; already-admitted detached children retain their own slots. This is not a cross-application deadlock prevention mechanism.

## Queue deadlines (v1.18.0)

Set `queueTimeout` in milliseconds on `app.scheduler({ limit, queueTimeout })` or on a command's `.concurrency({ limit, scope, queueTimeout })`. The shortest configured deadline across the app and all applicable policies wins. Values range from 1 to 2,147,483,647; omission keeps the previous behavior of waiting without a deadline.

The timer starts only when a ticket joins the queue. An expired ticket frees queue capacity without starting the command, running hooks, sending a response, or charging rate quota. It does not affect active slots. Execution `.timeout()` still starts independently after admission. A monotonic check before admission prevents expired work from running even when the event loop delays the queue timer.

During drain shutdown, queued work may still expire. Cancel shutdown drops remaining queued work as cancelled instead. `queueTimedOut` counts expiries separately from overload rejections and execution timeouts. The queue trace span is skipped with detail `queue-timeout`.

## Message ingress (v1.18.1)

Use `app.ingress({ limit: 32, maxBatchSize: 128 })` to bound work before routing and group metadata fetches. Both options default to 128; accepted values are integers from 1 to 10,000. Without `app.ingress()`, existing dispatch behavior is unchanged.

- The gate has no waiting queue. An ordinary message that arrives while it is full is skipped without routing, metadata fetches, or a `message` event. A slot stays occupied until that message's dispatch settles, including any scheduler wait, handlers, responses and finalizers. The gate limits concurrent **messages**, not the number of matching commands inside each message.
- Matching conversation answers bypass admission, including answers later in an accepted transport batch. Nonmatching answers are ordinary messages. Raw reaction and group events and detached listener work are outside the limit.
- The normalized `receiveBatch()` rejects an oversized batch with `IngressBatchLimitError` **before** normalizing or processing any message. This includes potential collector answers in that batch. Adapters can send smaller batches or use `receive()`. This guard does not bound batches already buffered by a transport or limit batch sizes in the legacy adapter.
- Explicit shutdown closes ingress, drains admitted dispatches, and reopens the gate on the next run. It does not forcibly interrupt handlers or a hung metadata fetch.
- `app.getIngressStats()` returns `active`, `admitted`, `dropped`, `oversizedBatches`, and `accepting`. Counters are cumulative per app, separate from scheduler counters. Trace marks shed messages skipped with detail `ingress-dropped`.

## Shutdown and observability

`shutdown: 'drain'` (default) closes admission and drains already queued and active scheduled executions. `shutdown: 'cancel'` drops queued work, requests cancellation of active executions and waits for settlement/finalizers. Managed applications also drain their existing admitted message dispatches before transport disconnect and plugin teardown. Standalone applications only get scheduler draining for scheduled work. `run()` reopens an idle closed scheduler; lifecycle reentry from scheduled callbacks is rejected to prevent self-deadlock. Shutdown is cooperative and has no forced deadline.

`app.getSchedulerStats()` returns immutable counters: active, queued, admitted, rejected, cancelled, timedOut, queueTimedOut, accepting. It is undefined until the scheduler is configured/used or the app stops. Counters are per app and cumulative; cancellation counts shutdown requests/dropped tickets, not all user errors. Trace adds a `queue` span for admission and waiting, marked skipped for rejected/cancelled queued requests. It contains no identity values. For full application bounds enable the application-wide scheduler; queue limits do not cap raw incoming messages or pre-admission metadata work.

## Verification and benchmark

Run `npm run build`, `npm run test:types`, `npm run test:declarations`, `npm test`, and `npm run benchmark:scheduler`. The local candidate passed 189 runtime tests with external dependency mocks, including 14 scheduler tests. The partial TypeScript 5.8.3 type check had the same dependency-related diagnostics as the v1.13.0 baseline. Full dependency installation was unavailable (offline cache miss for xtend and registry DNS failure). Real TypeScript 7 verification and live transport testing remain release gates.

Synthetic Node 22.16.0 sequential benchmark (alternating execution order, median of five rounds of 5,000): plain 13.999 µs/message, scheduled 21.643 µs/message. A 512-message burst with limit 8 / queue 128 had peak active 8, 136 admitted and 376 rejected, zero active/queued after settlement. This is an admission-control benchmark, not a network throughput prediction.

## Follow-up

Priority scheduling, retry/idempotency policies, distributed rate-limit storage, atomic shared-state helpers and transport-side buffering/control remain follow-up work. The previous release's dependency audit findings remain untriaged without an advisory-level audit report. Keep Trace and Prism performance profiling on the hardening roadmap; do not defer exploitable critical dependency vulnerabilities.
