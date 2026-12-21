import { traceSpan } from './trace.js'
import {
    validateConversationChange,
    type ConversationResult,
    type ConversationSnapshot,
    type ConversationState,
    type ConversationStore,
} from './conversation-store.js'

export interface TransitionOptions {
    /** Lifetime in milliseconds from a successful commit, including completion receipts. */
    ttl?: number
    /** Optional live policy check immediately before the write. */
    authorize?: () => boolean | Promise<boolean>
}

export interface ConversationWorkflow {
    read(): Promise<ConversationSnapshot | null>
    /** Null expected starts a new workflow. Null next finishes an existing workflow. */
    advance(expected: string | null, next: ConversationState | null, options?: TransitionOptions): Promise<ConversationResult>
}

export function checkWorkflowName(name: string): void {
    if (typeof name !== 'string' || !name.trim() || Buffer.byteLength(name) > 256) {
        throw new TypeError('Expected a nonempty workflow name or namespace of at most 256 bytes')
    }
}

export function bindWorkflow(store: ConversationStore, key: string, messageId: string, checkActive: () => void): ConversationWorkflow {
    return Object.freeze<ConversationWorkflow>({
        read() {
            return traceSpan('conversation', async () => {
                checkActive()
                const snapshot = await store.read(key)
                checkActive()
                return snapshot
            })
        },
        advance(expected, next, options = {}) {
            return traceSpan('conversation', async () => {
                checkActive()
                // Snapshot the proposal before an asynchronous policy can yield.
                const change = validateConversationChange({ expected, messageId, next, ttl: options.ttl ?? 900_000 })
                if (options.authorize !== undefined && await options.authorize() !== true) {
                    throw new Error('Conversation transition denied')
                }
                checkActive()
                const result = await store.commit(key, change)
                checkActive()
                return result
            })
        },
    })
}
