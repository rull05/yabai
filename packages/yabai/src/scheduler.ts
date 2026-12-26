import { AsyncLocalStorage } from 'node:async_hooks'
import { performance } from 'node:perf_hooks'
import type { AnyYabaiContext } from './types/index.js'
import { traceDetail, traceSpan, traceStatus } from './trace.js'
import { ExecutionError } from './command/control.js'

export type ConcurrencyScope = 'global' | 'chat' | 'sender'
export type ConcurrencyOptions = { limit: number; scope: ConcurrencyScope; strategy?: 'queue' | 'reject'; maxQueue?: number; queueTimeout?: number }
export type SchedulerOptions = { limit?: number; maxQueue?: number; shutdown?: 'drain' | 'cancel'; queueTimeout?: number }
export type SchedulerStats = Readonly<{ active: number; queued: number; admitted: number; rejected: number; cancelled: number; timedOut: number; queueTimedOut: number; accepting: boolean }>
type WithOptionalQueueTimeout<T> = Readonly<Required<Omit<T, 'queueTimeout'>> & { queueTimeout?: number }>
export type ConcurrencyPolicy = WithOptionalQueueTimeout<ConcurrencyOptions>
export type SchedulerConfiguration = WithOptionalQueueTimeout<SchedulerOptions>
const MAX_TIMER = 2_147_483_647
function integer(value: number, min: number, max: number): number {
    if (!Number.isSafeInteger(value) || value < min || value > max) throw new RangeError('Invalid scheduler limit')
    return value
}
export function createConcurrencyPolicy(options: ConcurrencyOptions): ConcurrencyPolicy {
    const { limit, scope, strategy = 'queue', maxQueue = 100, queueTimeout } = options
    if (!['global', 'chat', 'sender'].includes(scope) || !['queue', 'reject'].includes(strategy)) throw new TypeError('Invalid concurrency policy')
    return Object.freeze({ limit: integer(limit, 1, 10_000), scope, strategy, maxQueue: integer(maxQueue, 0, 10_000),
        ...(queueTimeout === undefined ? {} : { queueTimeout: validateTimeout(queueTimeout) }) })
}
export function validateTimeout(ms: number): number { return integer(ms, 1, MAX_TIMER) }
const signals = new WeakMap<object, AbortSignal>()
export function installSignal(context: object): void {
    Object.defineProperty(context, 'signal', { enumerable: true, configurable: true, get: () => { let signal = signals.get(context); if (!signal) signals.set(context, signal = new AbortController().signal); return signal } })
}
const deadlines = new WeakMap<AbortSignal, { at: number; expire(): void }>()
export function checkCancellation(context: object): void {
    const signal = signals.get(context)
    if (!signal) return
    const deadline = deadlines.get(signal)
    if (deadline && performance.now() >= deadline.at) deadline.expire()
    if (signal.aborted) throw signal.reason
}
export function isCancelled(context: object): boolean { return signals.get(context)?.aborted === true }
export function cancellationReason(context: object, error: unknown): unknown {
    try { checkCancellation(context); return error } catch (reason) { return reason }
}

type Key = { policy: ConcurrencyPolicy; identity: string }
type Admission = 'admitted' | 'skipped' | 'queue-timeout'
type Ticket = { keys: Key[]; controller: AbortController; granted: (result: Admission) => void; detach: () => void; expiresAt?: number }
type Marker = { scheduler: Scheduler; signal: AbortSignal; active: boolean; parent?: Marker }
const current = new AsyncLocalStorage<Marker>()
const schedulers = new WeakMap<object, Scheduler>()
export function hasScheduledAncestor(app: object): boolean {
    const scheduler = schedulers.get(app)
    if (!scheduler) return false
    for (let marker = current.getStore(); marker; marker = marker.parent) if (marker.scheduler === scheduler) return true
    return false
}
export function getScheduler(app: object): Scheduler | undefined { return schedulers.get(app) }
export function ensureScheduler(app: object): Scheduler {
    let scheduler = schedulers.get(app)
    if (!scheduler) schedulers.set(app, scheduler = new Scheduler())
    return scheduler
}
function overlaps(a: Key[], b: Key[]): boolean { return a.some(x => b.some(y => x.policy === y.policy && x.identity === y.identity)) }
function keysFor(policies: readonly ConcurrencyPolicy[], ctx: AnyYabaiContext): Key[] {
    return [...new Set(policies)].map(policy => {
        const identity = policy.scope === 'global' ? '*' : policy.scope === 'sender' ? ctx.sender?.jid || ctx.sender?.lid : ctx.chat?.id
        if (typeof identity !== 'string' || !identity) throw new ExecutionError('POLICY_IDENTITY', `Missing ${policy.scope} identity`)
        return { policy, identity }
    })
}

/** Admission is atomic across every policy. No slot is held while waiting. */
export class Scheduler {
    #limit = 256
    #maxQueue = 1024
    #queueTimeout?: number
    #queueTimer?: ReturnType<typeof setTimeout>
    #nextExpiry = Infinity
    #enabled = false
    #shutdown: 'drain' | 'cancel' = 'drain'
    #accepting = true
    #active = new Set<Ticket>()
    #queue: Ticket[] = []
    #counts = new Map<ConcurrencyPolicy, Map<string, number>>()
    #admitted = 0
    #rejected = 0
    #cancelled = 0
    #timedOut = 0
    #queueTimedOut = 0
    #drainers: (() => void)[] = []
    get enabled(): boolean { return this.#enabled }
    get configuration(): SchedulerConfiguration | undefined {
        return this.#enabled ? Object.freeze({ limit: this.#limit, maxQueue: this.#maxQueue, shutdown: this.#shutdown,
            ...(this.#queueTimeout === undefined ? {} : { queueTimeout: this.#queueTimeout }) }) : undefined
    }
    get accepting(): boolean { return this.#accepting }
    get stats(): SchedulerStats { return Object.freeze({ active: this.#active.size, queued: this.#queue.length, admitted: this.#admitted, rejected: this.#rejected, cancelled: this.#cancelled, timedOut: this.#timedOut, queueTimedOut: this.#queueTimedOut, accepting: this.#accepting }) }
    configure(options: SchedulerOptions): void {
        if (this.#active.size || this.#queue.length || !this.#accepting) throw new ExecutionError('INVALID_POLICY', 'Cannot configure a busy or closed scheduler')
        const { limit = 256, maxQueue = 1024, shutdown = 'drain', queueTimeout } = options
        if (shutdown !== 'drain' && shutdown !== 'cancel') throw new TypeError('Invalid scheduler shutdown mode')
        const nextLimit = integer(limit, 1, 10_000), nextQueue = integer(maxQueue, 0, 10_000)
        this.#queueTimeout = queueTimeout === undefined ? undefined : validateTimeout(queueTimeout)
        this.#limit = nextLimit; this.#maxQueue = nextQueue; this.#shutdown = shutdown; this.#enabled = true
    }
    assertExternal(): void {
        for (let marker = current.getStore(); marker; marker = marker.parent) {
            if (marker.scheduler === this && marker.active) throw new ExecutionError('INVALID_POLICY', 'Cannot stop or start a scheduler from its own execution')
        }
    }
    reopen(): void {
        if (this.#active.size || this.#queue.length) {
            if (!this.#accepting) throw new ExecutionError('INVALID_POLICY', 'Scheduler is draining')
            return
        }
        this.#accepting = true
    }
    close(): void {
        this.assertExternal()
        this.#accepting = false
        if (this.#shutdown === 'cancel') {
            for (const ticket of this.#queue.splice(0)) {
                this.#cancelled++; ticket.detach(); ticket.granted('skipped')
            }
            for (const ticket of this.#active) {
                if (!ticket.controller.signal.aborted) { this.#cancelled++; ticket.controller.abort(new ExecutionError('EXECUTION_CANCELLED', 'Scheduler is shutting down')) }
            }
        }
        this.pump()
    }
    drain(): Promise<void> {
        if (!this.#active.size && !this.#queue.length) return Promise.resolve()
        return new Promise(resolve => this.#drainers.push(resolve))
    }
    private count(key: Key): number { return this.#counts.get(key.policy)?.get(key.identity) ?? 0 }
    private available(keys: Key[]): boolean { return this.#active.size < this.#limit && keys.every(key => this.count(key) < key.policy.limit) }
    private admit(ticket: Ticket): void {
        for (const key of ticket.keys) {
            let counts = this.#counts.get(key.policy)
            if (!counts) this.#counts.set(key.policy, counts = new Map())
            counts.set(key.identity, this.count(key) + 1)
        }
        this.#active.add(ticket); this.#admitted++; ticket.granted('admitted')
    }
    private release(ticket: Ticket): void {
        ticket.detach()
        this.#active.delete(ticket)
        for (const key of ticket.keys) {
            const counts = this.#counts.get(key.policy)!, count = counts.get(key.identity)!
            if (count === 1) counts.delete(key.identity); else counts.set(key.identity, count - 1)
            if (!counts.size) this.#counts.delete(key.policy)
        }
        this.pump()
    }
    private setQueueTimer(at: number): void {
        if (this.#queueTimer !== undefined) clearTimeout(this.#queueTimer)
        this.#nextExpiry = at
        this.#queueTimer = at === Infinity ? undefined : setTimeout(() => {
            this.#queueTimer = undefined
            this.pump()
        }, Math.max(1, Math.ceil(at - performance.now())))
    }

    private expireWaiting(): void {
        if (this.#nextExpiry === Infinity) return
        const now = performance.now()
        if (now < this.#nextExpiry) {
            // Timers can wake before the monotonic deadline due to rounding.
            if (this.#queueTimer === undefined) this.setQueueTimer(this.#nextExpiry)
            return
        }
        let next = Infinity
        this.#queue = this.#queue.filter(ticket => {
            const deadline = ticket.expiresAt ?? Infinity
            if (deadline > now) {
                next = Math.min(next, deadline)
                return true
            }
            this.expireTicket(ticket)
            return false
        })
        this.setQueueTimer(next)
    }

    private expireTicket(ticket: Ticket): void {
        this.#queueTimedOut++
        ticket.detach()
        ticket.granted('queue-timeout')
    }

    private pump(): void {
        this.expireWaiting()
        // Preserve FIFO among conflicting identities; independent identities may proceed.
        const blocked: Ticket[] = []
        let removedEarliest = false
        for (let i = 0; i < this.#queue.length && this.#active.size < this.#limit;) {
            const ticket = this.#queue[i]
            if (!this.available(ticket.keys) || blocked.some(earlier => overlaps(earlier.keys, ticket.keys))) { blocked.push(ticket); i++; continue }
            this.#queue.splice(i, 1)
            if (ticket.expiresAt === this.#nextExpiry) removedEarliest = true
            if (ticket.expiresAt !== undefined && performance.now() >= ticket.expiresAt) this.expireTicket(ticket)
            else this.admit(ticket)
        }
        if (removedEarliest || (!this.#queue.length && this.#nextExpiry !== Infinity)) {
            let next = Infinity
            for (const ticket of this.#queue) next = Math.min(next, ticket.expiresAt ?? Infinity)
            this.setQueueTimer(next)
        }
        if (!this.#active.size && !this.#queue.length) for (const resolve of this.#drainers.splice(0)) resolve()
    }
    async run(context: AnyYabaiContext, policies: readonly ConcurrencyPolicy[], timeout: number | undefined, execute: () => Promise<void>): Promise<void> {
        // Nested work never waits on slots that an ancestor might hold. No policy is bypassed.
        const parent = current.getStore()
        let ancestor = parent
        while (ancestor && ancestor.scheduler !== this) ancestor = ancestor.parent
        if (!this.#accepting || (ancestor && (!ancestor.active || ancestor.signal.aborted))) { this.#rejected++; traceStatus('skipped'); return }
        // Free expired queue capacity even if the timer's callback has not run.
        if (this.#nextExpiry !== Infinity && performance.now() >= this.#nextExpiry) this.pump()
        const keys = keysFor(policies, context)
        const controller = new AbortController()
        const propagate = () => controller.abort(ancestor!.signal.reason)
        let ticket!: Ticket
        const ready = traceSpan('queue', () => new Promise<Admission>(resolve => {
            ticket = { keys, controller, granted: resolve, detach: () => ancestor?.signal.removeEventListener('abort', propagate) }
            const ahead = this.#queue.some(waiting => overlaps(waiting.keys, keys))
            if (this.available(keys) && !ahead && (this.#active.size < this.#limit)) {
                ancestor?.signal.addEventListener('abort', propagate, { once: true }); this.admit(ticket); return
            }
            if (ancestor || this.#queue.length >= this.#maxQueue || keys.some(key => key.policy.strategy === 'reject' || this.#queue.filter(waiting => overlaps(waiting.keys, [key])).length >= key.policy.maxQueue)) {
                this.#rejected++; resolve('skipped'); return
            }
            let wait = this.#queueTimeout ?? Infinity
            for (const policy of policies) wait = Math.min(wait, policy.queueTimeout ?? Infinity)
            if (wait !== Infinity) {
                ticket.expiresAt = performance.now() + wait
                if (ticket.expiresAt < this.#nextExpiry) this.setQueueTimer(ticket.expiresAt)
            }
            this.#queue.push(ticket)
        }).then(result => {
            if (result !== 'admitted') traceStatus('skipped')
            if (result === 'queue-timeout') traceDetail(result)
            return result
        }))
        if (await ready !== 'admitted') { traceStatus('skipped'); return }
        const marker: Marker = { scheduler: this, signal: controller.signal, active: true, parent }
        signals.set(context, controller.signal)
        let timer: ReturnType<typeof setTimeout> | undefined
        if (timeout !== undefined) {
            const expire = () => { if (!controller.signal.aborted) { this.#timedOut++; controller.abort(new ExecutionError('EXECUTION_TIMEOUT', 'Command execution timed out')) } }
            deadlines.set(controller.signal, { at: performance.now() + timeout, expire })
            timer = setTimeout(expire, timeout)
        }
        try { await current.run(marker, execute) }
        finally {
            marker.active = false
            if (timer !== undefined) clearTimeout(timer)
            deadlines.delete(controller.signal)
            this.release(ticket)
        }
    }
}
