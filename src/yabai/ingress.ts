import { IngressBatchLimitError } from '../transport/contract.js'
import { AsyncLocalStorage } from 'node:async_hooks'
import { traceDetail, traceStatus } from '../trace.js'

export interface IngressOptions {
    /** Maximum ordinary message dispatches in flight. There is no ingress queue. */
    readonly limit?: number
    /** Maximum messages in a normalized transport batch. */
    readonly maxBatchSize?: number
}

export type IngressStats = Readonly<{
    active: number
    admitted: number
    dropped: number
    oversizedBatches: number
    accepting: boolean
}>

type Dispatch = { gate: IngressGate; active: boolean; parent?: Dispatch }
const currentDispatch = new AsyncLocalStorage<Dispatch>()

function validateLimit(value: number): number {
    if (!Number.isSafeInteger(value) || value < 1 || value > 10_000) throw new RangeError('Invalid ingress limit')
    return value
}

/** Opt-in, zero-queue admission before routing. A lease lasts until dispatch settles. */
export class IngressGate {
    #options: Readonly<Required<IngressOptions>>
    #accepting = true
    #active = 0
    #admitted = 0
    #dropped = 0
    #oversizedBatches = 0
    #drained?: () => void

    constructor(options: IngressOptions) {
        this.#options = IngressGate.options(options)
    }

    private static options({ limit = 128, maxBatchSize = 128 }: IngressOptions): Readonly<Required<IngressOptions>> {
        return Object.freeze({ limit: validateLimit(limit), maxBatchSize: validateLimit(maxBatchSize) })
    }

    configure(options: IngressOptions): void {
        if (this.#active || !this.#accepting) throw new Error('Cannot configure a busy or closed ingress gate')
        this.#options = IngressGate.options(options)
    }

    get configuration(): Readonly<Required<IngressOptions>> { return this.#options }
    get stats(): IngressStats {
        return Object.freeze({ active: this.#active, admitted: this.#admitted, dropped: this.#dropped,
            oversizedBatches: this.#oversizedBatches, accepting: this.#accepting })
    }

    checkBatch(size: number): void {
        if (size <= this.#options.maxBatchSize) return
        this.#oversizedBatches++
        throw new IngressBatchLimitError(size, this.#options.maxBatchSize)
    }

    assertExternal(): void {
        for (let dispatch = currentDispatch.getStore(); dispatch; dispatch = dispatch.parent) {
            if (dispatch.gate === this && dispatch.active) throw new Error('Cannot start or stop the app from its own ingress dispatch')
        }
    }

    reopen(): void { this.#accepting = true }
    close(): void { this.#accepting = false }

    async drain(): Promise<void> {
        if (this.#active) await new Promise<void>(resolve => { this.#drained = resolve })
    }

    async dispatch<T>(run: () => Promise<T>, skipped: T): Promise<T> {
        if (!this.#accepting || this.#active >= this.#options.limit) {
            this.#dropped++
            traceStatus('skipped')
            traceDetail('ingress-dropped')
            return skipped
        }
        const dispatch = { gate: this, active: true, parent: currentDispatch.getStore() }
        this.#admitted++
        this.#active++
        try { return await currentDispatch.run(dispatch, run) }
        finally {
            dispatch.active = false
            if (--this.#active === 0) {
                const drained = this.#drained
                this.#drained = undefined
                drained?.()
            }
        }
    }
}
