import { randomUUID } from 'node:crypto'
import { isProxy } from 'node:util/types'

export type ConversationValue = null | boolean | number | string |
    readonly ConversationValue[] | { readonly [key: string]: ConversationValue }

export type ConversationState = {
    readonly step: string
    readonly data: ConversationValue
}
export type ConversationSnapshot = ConversationState & {
    readonly revision: string
    readonly expiresAt: number
}
export type ConversationChange = {
    /** Null creates a new session. Otherwise match the current revision exactly. */
    readonly expected: string | null
    readonly messageId: string
    /** Null finishes an existing session. */
    readonly next: ConversationState | null
    /** Milliseconds to retain the resulting state and recent message IDs. */
    readonly ttl: number
}
export type ConversationResult = 'applied' | 'conflict' | 'duplicate'
export interface ConversationStore {
    read(key: string): Promise<ConversationSnapshot | null>
    /** Expiry, duplicate detection, revision check and write must be atomic per key. */
    commit(key: string, change: ConversationChange): Promise<ConversationResult>
}

/** @internal Completed records retain only the bounded replay history. */
export type ConversationRecord = {
    readonly snapshot: ConversationSnapshot | null
    readonly expiresAt: number
    readonly messageIds: readonly string[]
}

/** @internal */
export function validateIdentifier(value: string, label: string, maxBytes = 256): void {
    if (typeof value !== 'string' || value.length > maxBytes || !value.trim() || Buffer.byteLength(value) > maxBytes) {
        throw new TypeError(`Invalid conversation ${label}`)
    }
}

export function validateConversationKey(key: string): void {
    validateIdentifier(key, 'key', 4096)
}

const MAX_BYTES = 64 * 1024
const unsafeKeys = new Set(['__proto__', 'constructor', 'prototype'])

function dataField<T extends object, K extends keyof T>(input: T, key: K): T[K] {
    if (!input || typeof input !== 'object' || isProxy(input)) throw new TypeError('Invalid conversation input')
    const field = Object.getOwnPropertyDescriptor(input, key)
    if (!field?.enumerable || !('value' in field)) throw new TypeError('Expected conversation data properties')
    return field.value
}

// Validate data properties before serialization: JSON.stringify alone runs
// getters/toJSON and silently drops or coerces unsupported values.
export function copyState(input: ConversationState): ConversationState {
    let remaining = MAX_BYTES
    function visit(value: unknown, depth: number): void {
        // Bound expansion even for deeply shared objects before stringifying.
        remaining -= typeof value === 'string' ? value.length + 2 : 1
        if (remaining < 0 || depth > 64) throw new RangeError('Conversation state too large or deeply nested')
        if (value === null || typeof value === 'boolean' || typeof value === 'string' || Number.isFinite(value)) return
        if (typeof value !== 'object' || isProxy(value)) throw new TypeError('Expected JSON conversation data')
        const array = Array.isArray(value)
        const prototype = Object.getPrototypeOf(value)
        if (array ? prototype !== Array.prototype : prototype !== Object.prototype && prototype !== null) {
            throw new TypeError('Expected a plain JSON object or array')
        }
        const keys = Reflect.ownKeys(value)
        if (array && keys.length !== value.length + 1) throw new TypeError('Expected a dense JSON array')
        for (const [index, key] of keys.entries()) {
            if (array && key === 'length') continue
            const field = Object.getOwnPropertyDescriptor(value, key)
            if (typeof key !== 'string' || unsafeKeys.has(key) || (array && key !== String(index)) ||
                !field?.enumerable || !('value' in field)) throw new TypeError('Invalid conversation data property')
            if (!array) remaining -= key.length
            visit(field.value, depth + 1)
        }
    }
    // A snapshot may be reused as input, but revision and expiry are store-owned.
    const state = { step: dataField(input, 'step'), data: dataField(input, 'data') }
    validateIdentifier(state.step, 'step')
    visit(state, 0)
    const json = JSON.stringify(state)
    if (Buffer.byteLength(json) > MAX_BYTES) throw new RangeError('Conversation state too large')
    return JSON.parse(json)
}

export function validateConversationChange(change: ConversationChange): ConversationChange {
    const expected = dataField(change, 'expected')
    const messageId = dataField(change, 'messageId')
    const next = dataField(change, 'next')
    const ttl = dataField(change, 'ttl')
    validateIdentifier(messageId, 'message ID')
    if (expected !== null) validateIdentifier(expected, 'revision')
    if (expected === null && next === null) throw new TypeError('Finishing a conversation requires a revision')
    if (!Number.isSafeInteger(ttl) || ttl < 1 || ttl > 2_147_483_647) throw new RangeError('Invalid conversation TTL')
    return { expected, messageId, ttl, next: next === null ? null : copyState(next) }
}

/** @internal Apply a validated change inside the store's critical section. */
export function transitionConversation(
    current: ConversationRecord | null, change: ConversationChange, now: number,
): ConversationRecord | 'duplicate' | 'conflict' {
    if (current && current.expiresAt <= now) current = null
    const previousIds = current?.messageIds ?? []
    if (previousIds.includes(change.messageId)) return 'duplicate'
    if ((current?.snapshot?.revision ?? null) !== change.expected) return 'conflict'
    const expiresAt = now + change.ttl
    const snapshot = change.next && { ...change.next, revision: randomUUID(), expiresAt }
    return { snapshot, expiresAt, messageIds: [...previousIds.slice(-63), change.messageId] }
}

export class MemoryConversationStore implements ConversationStore {
    readonly #records = new Map<string, ConversationRecord>()
    readonly #capacity: number

    constructor(capacity = 1024) {
        if (!Number.isSafeInteger(capacity) || capacity < 1) throw new RangeError('Invalid conversation store capacity')
        this.#capacity = capacity
    }

    async read(key: string): Promise<ConversationSnapshot | null> {
        validateConversationKey(key)
        const record = this.#records.get(key)
        if (!record) return null
        if (record.expiresAt <= Date.now()) {
            this.#records.delete(key)
            return null
        }
        return structuredClone(record.snapshot)
    }

    async commit(key: string, change: ConversationChange): Promise<ConversationResult> {
        validateConversationKey(key)
        const validated = validateConversationChange(change)
        // No awaits or user callbacks between reading the revision and writing it.
        const now = Date.now()
        const result = transitionConversation(this.#records.get(key) ?? null, validated, now)
        if (typeof result === 'string') return result
        if (!this.#records.has(key) && this.#records.size >= this.#capacity) {
            for (const [id, record] of this.#records) {
                if (record.expiresAt <= now) this.#records.delete(id)
            }
            if (this.#records.size >= this.#capacity) throw new Error('Conversation store capacity exceeded')
        }
        this.#records.set(key, result)
        return 'applied'
    }
}
