import type { DatabaseSync } from 'node:sqlite'
import { mkdir } from 'node:fs/promises'
import { dirname } from 'node:path'
import {
    copyState, transitionConversation, validateConversationChange, validateConversationKey, validateIdentifier,
    type ConversationChange, type ConversationRecord, type ConversationResult,
    type ConversationSnapshot, type ConversationStore,
} from './conversation-store.js'

export interface SqliteConversationStoreOptions {
    /** Database filename or path; relative paths resolve from the working directory. */
    readonly path: string
    readonly capacity?: number
    /** Create missing parent directories. Off by default. */
    readonly createDirectory?: boolean
}

/** Local, durable workflow storage. The caller owns the connection and must close it. */
export class SqliteConversationStore implements ConversationStore {
    readonly #db: DatabaseSync
    readonly #capacity: number
    readonly #select
    readonly #prune
    readonly #count
    readonly #upsert
    #closed = false

    private constructor(db: DatabaseSync, capacity: number) {
        this.#db = db
        this.#capacity = capacity
        db.exec(`
            PRAGMA busy_timeout = 250;
            CREATE TABLE IF NOT EXISTS yabai_conversations_v1 (
                owner TEXT PRIMARY KEY NOT NULL,
                expires_at INTEGER NOT NULL,
                record TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS yabai_conversations_expiry_v1 ON yabai_conversations_v1(expires_at);
        `)
        this.#select = db.prepare('SELECT record, expires_at FROM yabai_conversations_v1 WHERE owner = ? AND expires_at > ?')
        this.#prune = db.prepare('DELETE FROM yabai_conversations_v1 WHERE expires_at <= ?')
        this.#count = db.prepare('SELECT count(*) AS total FROM yabai_conversations_v1')
        this.#upsert = db.prepare(`
            INSERT INTO yabai_conversations_v1 (owner, expires_at, record) VALUES (?, ?, ?)
            ON CONFLICT(owner) DO UPDATE SET expires_at = excluded.expires_at, record = excluded.record
        `)
    }

    static open(path: string, capacity?: number): Promise<SqliteConversationStore>
    static open(options: SqliteConversationStoreOptions): Promise<SqliteConversationStore>
    static async open(input: string | SqliteConversationStoreOptions, legacyCapacity = 1024): Promise<SqliteConversationStore> {
        const options: SqliteConversationStoreOptions = typeof input === 'string'
            ? { path: input, capacity: legacyCapacity } : input
        if (!options || typeof options !== 'object') throw new TypeError('Invalid conversation database options')
        const { path, capacity = 1024, createDirectory = false } = options
        if (typeof path !== 'string' || !path.trim()) throw new TypeError('Invalid conversation database path')
        if (!Number.isSafeInteger(capacity) || capacity < 1) throw new RangeError('Invalid conversation store capacity')
        if (typeof createDirectory !== 'boolean') throw new TypeError('Invalid createDirectory option')
        const { DatabaseSync } = await import('node:sqlite')
        if (createDirectory && path !== ':memory:') await mkdir(dirname(path), { recursive: true })
        const db = new DatabaseSync(path)
        try {
            return new SqliteConversationStore(db, capacity)
        } catch (error) {
            db.close()
            throw error
        }
    }

    close(): void {
        if (this.#closed) return
        this.#db.close()
        this.#closed = true
    }

    #owner(key: string): string {
        if (this.#closed) throw new Error('Conversation store is closed')
        validateConversationKey(key)
        // Preserve distinct JS strings even when they contain lone UTF-16 surrogates.
        return JSON.stringify(key)
    }

    #load(owner: string, now: number): ConversationRecord | null {
        const row = this.#select.get(owner, now)
        if (!row) return null
        try {
            const record: ConversationRecord = JSON.parse(row.record as string)
            if (record.expiresAt !== row.expires_at || !Array.isArray(record.messageIds) ||
                !record.messageIds.length || record.messageIds.length > 64) {
                throw new Error('Invalid replay history')
            }
            for (const id of record.messageIds) validateIdentifier(id, 'message ID')
            if (record.snapshot !== null) {
                const { revision, expiresAt, ...state } = record.snapshot
                if (expiresAt !== record.expiresAt) throw new Error('Mismatched expiry')
                validateIdentifier(revision, 'revision')
                copyState(state)
            }
            return record
        } catch {
            // SyntaxError can otherwise include part of the stored conversation.
            throw new Error('Invalid conversation record')
        }
    }

    async read(key: string): Promise<ConversationSnapshot | null> {
        return this.#load(this.#owner(key), Date.now())?.snapshot ?? null
    }

    async commit(key: string, change: ConversationChange): Promise<ConversationResult> {
        const owner = this.#owner(key)
        const validated = validateConversationChange(change)
        // Lock before reading the revision. No awaits or user callbacks inside the transaction.
        this.#db.exec('BEGIN IMMEDIATE')
        try {
            const now = Date.now()
            this.#prune.run(now)
            const current = this.#load(owner, now)
            const result = transitionConversation(current, validated, now)
            if (typeof result !== 'string') {
                if (!current && Number(this.#count.get()!.total) >= this.#capacity) {
                    throw new Error('Conversation store capacity exceeded')
                }
                this.#upsert.run(owner, result.expiresAt, JSON.stringify(result))
            }
            this.#db.exec('COMMIT')
            return typeof result === 'string' ? result : 'applied'
        } catch (error) {
            try { this.#db.exec('ROLLBACK') }
            catch { this.close() }
            throw error
        }
    }
}
