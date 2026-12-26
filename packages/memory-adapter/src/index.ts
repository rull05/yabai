import type {
    TransportAdapter, TransportGroup, TransportIdentity, TransportIngress,
    TransportMessage, TransportReaction, TransportReceipt, TransportText,
} from 'yabai/transport'

export interface MemoryAdapterOptions {
    readonly identity: TransportIdentity
    /** Maximum number of captured deliveries retained until drained. */
    readonly outboxCapacity?: number
    /** Maximum number of group snapshots held by the adapter. */
    readonly groupCapacity?: number
}

export interface MemoryDelivery extends TransportText, TransportReceipt {}

function capacity(value: number): number {
    if (!Number.isSafeInteger(value) || value < 1) throw new RangeError('Expected a positive integer capacity')
    return value
}

/** An in-process fixture, not a connection to WhatsApp. */
export class MemoryAdapter implements TransportAdapter {
    readonly name = 'memory'
    readonly identity: TransportIdentity
    readonly #outboxCapacity: number
    readonly #groupCapacity: number
    readonly #groups = new Map<string, TransportGroup>()
    #outbox: MemoryDelivery[] = []
    #ingress?: TransportIngress
    #sequence = 0

    constructor(options: MemoryAdapterOptions) {
        this.identity = Object.freeze({ ...options.identity })
        this.#outboxCapacity = capacity(options.outboxCapacity ?? 1024)
        this.#groupCapacity = capacity(options.groupCapacity ?? 1024)
    }

    async start(ingress: TransportIngress): Promise<void> {
        if (this.#ingress) throw new Error('Memory adapter is already connected')
        this.#ingress = ingress
    }

    async stop(): Promise<void> { this.#ingress = undefined }

    #connection(): TransportIngress {
        if (!this.#ingress) throw new Error('Memory adapter is not connected')
        return this.#ingress
    }

    async sendText(request: TransportText): Promise<TransportReceipt> {
        this.#connection()
        if (this.#outbox.length >= this.#outboxCapacity) throw new Error('Memory adapter outbox capacity exceeded')
        const id = `memory-${++this.#sequence}`
        this.#outbox.push({ ...structuredClone(request), id })
        return { id }
    }

    async groupMetadata(chatId: string): Promise<TransportGroup> {
        this.#connection()
        const group = this.#groups.get(chatId)
        if (!group) throw new Error('Memory adapter has no metadata for this group')
        return structuredClone(group)
    }

    /** Set a fixture snapshot and notify the connected core to discard cached roles. */
    setGroup(group: TransportGroup): void {
        if (!/^\d+(?:-\d+)?@g\.us$/.test(group.id)) throw new TypeError('Invalid group ID')
        if (!this.#groups.has(group.id) && this.#groups.size >= this.#groupCapacity) {
            throw new Error('Memory adapter group capacity exceeded')
        }
        this.#groups.set(group.id, structuredClone(group))
        this.#ingress?.invalidateGroup(group.id)
    }

    drainOutbox(): MemoryDelivery[] {
        const deliveries = this.#outbox
        this.#outbox = []
        return deliveries
    }

    async receive(message: TransportMessage): Promise<void> { await this.#connection().receive(message) }
    async receiveBatch(messages: readonly TransportMessage[]): Promise<void> { await this.#connection().receiveBatch(messages) }
    reaction(reaction: TransportReaction): void { this.#connection().reaction(reaction) }
}
