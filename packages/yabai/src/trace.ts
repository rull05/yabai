import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'
import { performance } from 'node:perf_hooks'
import type { ExecutionStage } from './command/control.js'

export type TraceStage = ExecutionStage | 'conversation' | 'queue' | 'message' | 'routing' | 'candidate' | 'match' | 'hears' | 'command' | 'context' | 'metadata' | 'compiler' | 'response' | 'send' | 'error' | 'finalize' | 'prepareApplication' | 'startApplication' | 'stopApplication' | 'pluginResolve' | 'pluginStart' | 'pluginStop' | 'transportConnect' | 'transportDisconnect'
export type TraceStatus = 'ok' | 'error' | 'stopped' | 'skipped'
export type TraceDetail = 'hit' | 'miss' | 'shared' | 'cooldown' | 'fetch' | 'basic' | 'full' | 'eager' | 'prism' | 'dynamic' | 'compiled' | 'unmatched' | 'ignored' | 'queue-timeout' | 'ingress-dropped'
export type TraceEvent = Readonly<{
    traceId: string
    spanId: string
    parentSpanId?: string
    stage: TraceStage
    status: TraceStatus
    /** Unix epoch milliseconds at span start; duration uses a monotonic clock. */
    timestamp: number
    duration: number
    /** Static declaration name, never the matched command text. */
    name?: string
    detail?: TraceDetail
}>
export type TraceObserver = (event: TraceEvent) => void | PromiseLike<void>
export type TraceOptions = { sampleRate?: number; maxSpans?: number; maxPendingObservers?: number }
export type TraceStats = Readonly<{ roots: number; sampled: number; emitted: number; droppedSpans: number; droppedObservers: number; observerErrors: number; pendingObservers: number; commands: number; commandErrors: number; compilerHits: number; compilerMisses: number; metadataFetches: number; metadataHits: number; metadataShared: number; metadataFailures: number }>

const MAX_SUBSCRIPTIONS = 64
const stages = new Set<TraceStage>(['conversation','queue','message','routing','candidate','match','hears','command','context','metadata','compiler','response','send','error','finalize','prepareApplication','startApplication','stopApplication','pluginResolve','pluginStart','pluginStop','transportConnect','transportDisconnect','guard','prepare','derive','validation','resolve','authorize','rateLimit','beforeAction','action','afterAction'])
type Subscription = Readonly<{ stage?: TraceStage; observer: TraceObserver }>
export class TraceSubscriptions {
    #subscriptions: Subscription[] = []
    #sealed = false
    private add(observer: TraceObserver, stage?: TraceStage): this {
        if (this.#sealed || this.#subscriptions.length >= MAX_SUBSCRIPTIONS || typeof observer !== 'function' || (stage !== undefined && !stages.has(stage))) throw new TypeError('Invalid trace subscription')
        this.#subscriptions.push(Object.freeze({ stage, observer }))
        return this
    }
    on(stage: TraceStage, observer: TraceObserver): this { return this.add(observer, stage) }
    onSpan(observer: TraceObserver): this { return this.add(observer) }
    onAction(observer: TraceObserver): this { return this.on('action', observer) }
    onValidation(observer: TraceObserver): this { return this.on('validation', observer) }
    onContext(observer: TraceObserver): this { return this.on('context', observer) }
    onSlowCommand(thresholdMs: number, observer: TraceObserver): this {
        if (!Number.isFinite(thresholdMs) || thresholdMs < 0 || typeof observer !== 'function') throw new TypeError('Invalid slow-command subscription')
        return this.on('command', event => { if (event.duration >= thresholdMs) return observer(event) })
    }
    /** @internal */
    seal(): readonly Subscription[] { this.#sealed = true; return Object.freeze([...this.#subscriptions]) }
}

type Session = { engine: TraceEngine; id: string; sequence: number; active: boolean }
type Span = { session: Session; id: string; active: boolean; status: TraceStatus; detail?: TraceDetail }
// Suppressed observers cannot recursively trace their own work, including async continuations.
const suppressed = Symbol('trace observer')
const storage = new AsyncLocalStorage<Span | typeof suppressed | undefined>()
function current(): Span | undefined {
    const value = storage.getStore()
    return value && value !== suppressed && value.active && value.session.active ? value : undefined
}

function boundedInteger(value: number, min: number, max: number): number {
    if (!Number.isSafeInteger(value) || value < min || value > max) throw new RangeError('Invalid trace limit')
    return value
}

/** @internal Owns configuration and bounded asynchronous observer delivery per application. */
export class TraceEngine {
    readonly #subscriptions: readonly Subscription[]
    readonly #sampleRate: number
    readonly maxSpans: number
    readonly #maxPending: number
    #stats = { roots: 0, sampled: 0, emitted: 0, droppedSpans: 0, droppedObservers: 0, observerErrors: 0, pendingObservers: 0, commands: 0, commandErrors: 0, compilerHits: 0, compilerMisses: 0, metadataFetches: 0, metadataHits: 0, metadataShared: 0, metadataFailures: 0 }
    constructor(configure: (subscriptions: TraceSubscriptions) => unknown, options: TraceOptions = {}) {
        this.#sampleRate = options.sampleRate ?? 1
        if (!Number.isFinite(this.#sampleRate) || this.#sampleRate < 0 || this.#sampleRate > 1) throw new RangeError('Invalid trace sample rate')
        this.maxSpans = boundedInteger(options.maxSpans ?? 2048, 1, 100_000)
        this.#maxPending = boundedInteger(options.maxPendingObservers ?? 1024, 1, 100_000)
        const subscriptions = new TraceSubscriptions()
        const result = configure(subscriptions)
        if (result && typeof (result as PromiseLike<unknown>).then === 'function') {
            void Promise.resolve(result).catch(() => {})
            throw new TypeError('Trace configuration must be synchronous')
        }
        this.#subscriptions = subscriptions.seal()
    }
    get stats(): TraceStats { return Object.freeze({ ...this.#stats }) }
    dropSpan(): void { this.#stats.droppedSpans++ }
    root<T>(stage: TraceStage, fn: () => T): T {
        if (storage.getStore() === suppressed) return fn()
        this.#stats.roots++
        if (!this.#subscriptions.length || this.#sampleRate === 0 || (this.#sampleRate < 1 && Math.random() >= this.#sampleRate)) return storage.run(undefined, fn)
        this.#stats.sampled++
        const session: Session = { engine: this, id: randomUUID().replaceAll('-', ''), sequence: 0, active: true }
        return runSpan(session, undefined, stage, fn)
    }
    emit(event: TraceEvent): void {
        this.#stats.emitted++
        if (event.stage === 'command') {
            this.#stats.commands++
            if (event.status === 'error') this.#stats.commandErrors++
        } else if (event.stage === 'compiler') {
            if (event.detail === 'hit') this.#stats.compilerHits++
            if (event.detail === 'miss') this.#stats.compilerMisses++
        } else if (event.stage === 'metadata') {
            if (event.detail === 'fetch') this.#stats.metadataFetches++
            if (event.detail === 'hit') this.#stats.metadataHits++
            if (event.detail === 'shared') this.#stats.metadataShared++
            if (event.status === 'error') this.#stats.metadataFailures++
        }
        for (const { stage, observer } of this.#subscriptions) {
            if (stage !== undefined && stage !== event.stage) continue
            if (this.#stats.pendingObservers >= this.#maxPending) { this.#stats.droppedObservers++; continue }
            try {
                storage.run(suppressed, () => {
                    const result = observer(event)
                    if (result && typeof result.then === 'function') {
                        this.#stats.pendingObservers++
                        void Promise.resolve(result).catch(() => { this.#stats.observerErrors++ }).finally(() => { this.#stats.pendingObservers-- })
                    }
                })
            } catch { this.#stats.observerErrors++ }
        }
    }
}

function runSpan<T>(session: Session, parent: Span | undefined, stage: TraceStage, fn: () => T, name?: string): T {
    const span: Span = { session, id: (++session.sequence).toString(16).padStart(16, '0'), active: true, status: 'ok' }
    const start = performance.now(), timestamp = performance.timeOrigin + start
    const finish = (failed: boolean) => {
        if (!span.active) return
        span.active = false
        // Detached work that outlives its root must not produce orphan telemetry.
        if (!session.active) { session.engine.dropSpan(); return }
        if (!parent) session.active = false
        const event: TraceEvent = Object.freeze({ traceId: session.id, spanId: span.id, ...(parent ? { parentSpanId: parent.id } : {}), stage,
            status: failed ? 'error' : span.status, timestamp, duration: Math.max(0, performance.now() - start),
            ...(typeof name === 'string' ? { name } : {}), ...(span.detail === undefined ? {} : { detail: span.detail }) })
        session.engine.emit(event)
    }
    try {
        const result = storage.run(span, fn)
        if (result instanceof Promise) return result.then(value => { finish(false); return value }, error => { finish(true); throw error }) as T
        finish(false)
        return result
    } catch (error) { finish(true); throw error }
}

/** @internal Fast no-trace path preserves the original return value and synchronous behavior. */
export function traceSpan<T>(stage: TraceStage, fn: () => T, name?: string): T {
    const parent = current()
    if (!parent) return fn()
    if (parent.session.sequence >= parent.session.engine.maxSpans) {
        parent.session.engine.dropSpan()
        // Don't accidentally annotate the parent with a dropped child's outcome.
        return storage.run(undefined, fn)
    }
    return runSpan(parent.session, parent, stage, fn, name)
}
/** @internal Mark handled failures and execution-control outcomes without exporting exception content. */
export function traceStatus(status: TraceStatus): void {
    const span = current()
    if (span && span.status !== 'error') span.status = status
}
/** @internal Only controlled diagnostic labels, never raw values. */
export function traceDetail(detail: TraceDetail): void { const span = current(); if (span) span.detail = detail }

/** @internal Disabled applications do not inherit another application's active trace. */
export function withoutTrace<T>(fn: () => T): T { return current() ? storage.run(undefined, fn) : fn() }
/** @internal */
export function hasActiveTrace(): boolean { return current() !== undefined }
