# Trace — structured observability (v1.13.0)

Trace is opt-in and independent of `.compile()` and `.prism()`. It reports completed, immutable spans with a correlation ID, a trace-local span ID, parent ID, start timestamp (epoch milliseconds), duration (monotonic milliseconds), stage and status. It records the framework's own boundaries, not arbitrary application or adapter operations.

```ts
const app = new Yabai({ auth })
    .compile()
    .prism()
    .trace(trace => trace
        .onSpan(event => { console.log(event) })
        .onAction(event => { metrics.observe('action_ms', event.duration) })
        .onSlowCommand(100, event => { console.warn(event.name, event.duration) }),
        { sampleRate: 0.01 })
```

`metrics` is an application-provided collector; Yabai does not depend on one. The configuration callback is synchronous. `.trace()` replaces the previous configuration atomically; existing roots retain their original observer snapshots. `.disableTrace()` disables tracing of future roots. `getTraceStats()` returns a frozen snapshot for the current configuration, or `undefined` if disabled.

## API

- `onSpan(observer)`: all completed spans.
- `on(stage, observer)`: only a specified stage.
- `onAction`, `onValidation`, `onContext`: convenience subscriptions.
- `onSlowCommand(thresholdMs, observer)`: completed command spans at or above a nonnegative duration threshold, including failed or cancelled commands.
- Observers may return a promise. Their asynchronous completion is **not awaited** by the framework. Synchronous observer work still runs on the application thread; keep it short. Errors and rejected promises are counted, not rethrown into command execution. Observers are trusted code and should not mutate declarations or execute business actions.

```ts
import type { TraceEvent } from 'yabai'

function exportSpan(event: TraceEvent): void {
    // Submit metadata to your own bounded collector.
}
app.trace(trace => trace.onSpan(exportSpan), {
    sampleRate: 0.1,
    maxSpans: 2048,
    maxPendingObservers: 1024
})
```

| Option | Default | Valid range |
|---|---:|---|
| `sampleRate` | 1 | 0–1, sampled per root |
| `maxSpans` | 2048 | Integer 1–100000, includes the root |
| `maxPendingObservers` | 1024 | Integer 1–100000, per trace configuration |

At most 64 subscriptions per configuration. When a root exceeds its span budget, further span subtrees are suppressed; `droppedSpans` counts observed budget rejections and late span completions, not every hypothetical child. When pending asynchronous observers reach the limit, additional matching observer calls (including synchronous observers) are dropped rather than queued. No event history or raw payload buffer is retained by Trace. Applications remain responsible for bounding exporter queues, external telemetry storage and asynchronous work started by observers. Trace does not cancel or await pending observers at shutdown. Replacing a configuration does not cancel its previously pending observers.

## Span categories and semantics

- `message`: root for `app.handle()`; `routing`, `candidate`, `match`, `hears`, `context`, `metadata` cover framework dispatch and preparation. Unmatched and nonadmitted messages are marked skipped. A candidate is not necessarily a matched command.
- `command`: the actual selected command including redirects, with static declaration name and engine detail (`dynamic`/`compiled`). Redirect commands are child spans of the active source stage. Root/message status describes dispatch, not a rollup of all handled command failures; inspect command spans for command outcomes.
- `guard`, `prepare`, `derive`, `validation`, `resolve`, `authorize`, `rateLimit`, `beforeAction`, `action`, `afterAction`: actual lifecycle work; multiple validation or other hooks can emit multiple spans. The two engines use the same categories. Guard denial and explicit cancellation mark the stage and command as `skipped` or `stopped`. A handled exception still marks the command as `error`.
- `response`: framework handling of automatic results (including nonresponding results); `send`: actual `YabaiMessage.send()`/`reply()`/`resend()` socket calls. Direct calls to the raw socket or other adapters are not traced. Action duration includes child response and send work; timings are inclusive and should not be summed blindly.
- `error`, `finalize`: error processing and finalization. A finalizer failure marks the finalization and command trace as error but does not change the execution outcome object or existing cleanup behavior.
- `compiler`: cache lookup and compilation (`hit` or `miss`). Prewarming outside a traced root is not observed.
- `context`: eager/basic construction, deferred group hydration (`full`), or command context construction; `metadata`: resolver operation (`hit`, `fetch`, `shared`, `cooldown`). In eager mode metadata is a sibling of message context creation; in deferred mode it is nested inside hydration when applicable. Metadata failures are marked without emitting raw errors.
- `prepareApplication`, `startApplication`, `stopApplication`: lifecycle roots; `pluginResolve`, `pluginStart`, `pluginStop`, `transportConnect`, `transportDisconnect` cover dependency resolution and hooks, including rollback. A shared in-flight preparation/start/stop operation is traced by its initiating root, not repeated per caller. Existing transport reconnect events outside these boundaries are not instrumented.

`TraceEvent.status` is one of `ok`, `error`, `stopped`, `skipped`. Completion events are emitted in completion order, not start order. Group spans by `traceId`, join on `parentSpanId`, and use timestamp/duration for timelines. Concurrent messages have independent roots. AsyncLocalStorage keeps nested redirects and concurrent spans separate; late detached work cannot create new spans in a closed root. A started child that finishes after its root is dropped. Observer reentry is suppressed, and disabled applications do not inherit a different application's trace. Direct standalone `Command.handle()` calls outside an application root are not traced.

## Privacy and interoperability

Trace events intentionally omit message text, JIDs, participant names, arguments, options, credentials, results, context objects, exception messages and stacks. Static command/plugin declaration names are included; do not put private data in names. Existing application logger behavior is unchanged. Trace does not redact custom logging or code in user observers.

The exported event has 32-hex-character trace IDs and 16-hex-character trace-local span IDs, parent linkage and timestamps, so a user-provided exporter can map them into a tracing backend. This release is **not** a native OpenTelemetry SDK integration, does not propagate W3C trace headers, and does not create OpenTelemetry span objects. An actual adapter can be developed independently using the typed observer API.

## Counters

`roots`, `sampled`, `emitted`, `droppedSpans`, `droppedObservers`, `observerErrors`, `pendingObservers`, `commands`, `commandErrors`, `compilerHits`, `compilerMisses`, `metadataFetches`, `metadataHits`, `metadataShared`, `metadataFailures`.

Apart from root and observer accounting, counters reflect recorded sampled spans, not total application activity. Metadata failures count failed resolution attempts including shared failures and cooldown suppressions; fetches count attempts, not successful requests. To obtain exact unsampled counts use full sampling with sufficient span budget, and remember that work outside the trace boundary is not counted.

## Verification and performance

Run `npm run build`, `npm run test:types`, `npm run test:declarations`, `npm test`, and `npm run benchmark:trace`. Optionally set `YABAI_BASELINE=/absolute/path/to/previous/dist/index.js` for a comparison with a separately built previous release. The benchmark uses a synchronous counter observer, compiled execution, synthetic private messages and no network. Real exporter cost depends on the application; sampling is recommended for high-volume deployments.
