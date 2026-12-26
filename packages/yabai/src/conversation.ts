import { traceSpan } from './trace.js'
import { notifyCollectorReady } from './transport/batch.js'
import { AsyncLocalStorage } from 'node:async_hooks'
import type { MessageEnvelope } from './transport/types.js'
import { conversationSource, ownerKey } from './message/conversation-source.js'
import { checkCancellation } from './scheduler.js'
import { MemoryConversationStore, type ConversationStore } from './conversation-store.js'
import { bindWorkflow, checkWorkflowName, type ConversationWorkflow } from './conversation-workflow.js'
import { readMessageEnvelope } from './message/message.js'
import type { AnyYabaiContext } from './types/index.js'

export interface WaitOptions {
    /** Milliseconds, from registration through prompt, validation and authorization. */
    timeout?: number
    /** Nonmatching replies continue to ordinary routing. */
    filter?: (text: string) => boolean
    /** Check current permissions before returning an accepted answer. */
    authorize?: () => boolean | Promise<boolean>
}
export interface Conversation {
    readonly state: Record<string, unknown>
    workflow(name: string): ConversationWorkflow
    waitFor(options?: WaitOptions): Promise<string>
    waitForReaction(messageId: string, options?: WaitOptions): Promise<string>
    ask<T>(prompt: string, schema: { parseAsync(value: unknown): Promise<T> }, options?: WaitOptions): Promise<T>
    cancel(): void
}

type Waiter = { reactionTarget?: string; offer(text: string): boolean; reject(error: unknown): void }
type Session = { waiter?: Waiter; close(): void }

type Execution = { parent?: Execution; tracked: boolean }

export class ConversationRegistry {
    private storage?: { store: ConversationStore; namespace: string }
    private readonly standalone = new AsyncLocalStorage<Execution>()
    private active = 0
    private drained?: () => void
    readonly sessions = new Map<string, Session>()
    private readonly consumed = new Set<string>()
    closed = false

    configureStore(store: ConversationStore, namespace: string): void {
        checkWorkflowName(namespace)
        if (typeof store?.read !== 'function' || typeof store.commit !== 'function') throw new TypeError('Invalid conversation store')
        if (this.storage) throw new Error('Conversation store already configured or in use')
        this.storage = { store, namespace }
    }

    getStorage() {
        return this.storage ??= { store: new MemoryConversationStore(), namespace: 'local' }
    }

    // Managed dispatch and scheduled executions already have their own drain barriers.
    async runStandalone(execute: () => Promise<void>): Promise<void> {
        const execution = { parent: this.standalone.getStore(), tracked: false }
        try {
            await this.standalone.run(execution, execute)
        } finally {
            if (execution.tracked) {
                execution.tracked = false
                if (--this.active === 0) this.drained?.()
            }
        }
    }

    trackExecution(): void {
        const execution = this.standalone.getStore()
        if (execution && !execution.tracked && !this.closed) {
            execution.tracked = true
            this.active++
        }
    }

    assertExternal(): void {
        for (let execution = this.standalone.getStore(); execution; execution = execution.parent) {
            if (execution.tracked) throw new Error('Cannot stop an application from its own conversation')
        }
    }

    async drain(): Promise<void> {
        if (this.active) await new Promise<void>(resolve => { this.drained = resolve })
        this.drained = undefined
    }

    deliver(message: MessageEnvelope): boolean {
        if ((!this.sessions.size && !this.consumed.size) || !message.key.id) return false
        const key = ownerKey(message)
        if (!key) return false
        const id = JSON.stringify([key, message.key.id])
        if (this.consumed.has(id)) return true
        const waiter = this.sessions.get(key)?.waiter
        if (!waiter) return false
        const envelope = readMessageEnvelope(message)
        const reaction = envelope.message?.reactionMessage
        if (reaction) {
            if (!waiter.reactionTarget || reaction.key?.id !== waiter.reactionTarget ||
                reaction.key.remoteJid !== message.key.remoteJid) return false
        } else if (waiter.reactionTarget) return false
        const text = reaction ? reaction.text : envelope.text
        if (typeof text !== 'string' || !text || !waiter.offer(text)) return false
        this.consumed.add(id)
        if (this.consumed.size > 4096) this.consumed.delete(this.consumed.values().next().value!)
        return true
    }

    close(): void {
        this.closed = true
        for (const session of this.sessions.values()) session.close()
        this.consumed.clear()
    }
}
const registries = new WeakMap<object, ConversationRegistry>()
export function conversations(app: object): ConversationRegistry {
    let registry = registries.get(app)
    if (!registry) registries.set(app, registry = new ConversationRegistry())
    return registry
}

function create(ctx: AnyYabaiContext): Conversation {
    const registry = conversations(ctx.yabai)
    registry.trackExecution()
    const source = conversationSource(ctx)
    const key = source?.owner
    let cancelled = false
    const session: Session = {
        close() {
            cancelled = true
            session.waiter?.reject(new Error('Conversation cancelled'))
            if (key && registry.sessions.get(key) === session) registry.sessions.delete(key)
        },
    }
    function checkActive(): void {
        checkCancellation(ctx)
        if (registry.closed || cancelled) throw new Error('Conversation cancelled')
    }

    async function collect<T>(decode: (text: string) => Promise<T>, options: WaitOptions, prompt?: string, reactionTarget?: string): Promise<T> {
        const signal = ctx.signal
        checkActive()
        if (!key) throw new Error('Conversation unavailable')
        const timeout = options.timeout ?? 60_000
        if (!Number.isInteger(timeout) || timeout < 1 || timeout > 300_000) throw new RangeError('Invalid conversation timeout')
        const current = registry.sessions.get(key)
        if ((current && current !== session) || session.waiter) throw new Error('Conversation already active')
        if (!current && registry.sessions.size >= 1024) throw new Error('Conversation capacity exceeded')
        registry.sessions.set(key, session)
        let accept!: (text: string) => void, reject!: (error: unknown) => void
        const answer = new Promise<string>(resolve => { accept = resolve })
        const failure = new Promise<never>((_, fail) => { reject = fail })
        const abort = () => reject(signal.reason)
        const deadline = performance.now() + timeout
        function checkDeadline() {
            checkActive()
            if (performance.now() >= deadline) throw new Error('Conversation timed out')
        }
        const timer = setTimeout(() => reject(new Error('Conversation timed out')), timeout)
        signal.addEventListener('abort', abort, { once: true })
        let claimed = false
        session.waiter = {
            reactionTarget,
            reject,
            offer(text) {
                if (claimed) return false
                try {
                    checkDeadline()
                    if (options.filter && options.filter(text) !== true) return false
                } catch (error) {
                    claimed = true
                    reject(error)
                    return true
                }
                claimed = true
                accept(text)
                return true
            },
        }
        let inFlight: Promise<unknown> | undefined
        try {
            notifyCollectorReady(ctx.yabai)
            inFlight = prompt === undefined ? undefined : ctx.reply(prompt)
            const [, text] = await Promise.race([failure, Promise.all([inFlight, answer])])
            checkDeadline()
            const decoding = decode(text)
            inFlight = decoding
            const value = await Promise.race([failure, decoding])
            checkDeadline()
            if (options.authorize !== undefined) {
                inFlight = Promise.resolve(options.authorize())
                if (await Promise.race([failure, inFlight]) !== true) throw new Error('Conversation transition denied')
            }
            checkDeadline()
            return value
        } finally {
            clearTimeout(timer)
            signal.removeEventListener('abort', abort)
            delete session.waiter
            // Cancellation does not terminate a running validator, policy or send.
            await inFlight?.catch(() => {})
        }
    }
    return Object.freeze<Conversation>({
        state: Object.create(null),
        workflow(name) {
            checkActive()
            checkWorkflowName(name)
            if (!key || typeof source?.messageId !== 'string' || !source.messageId.trim()) {
                throw new Error('Workflow requires a sender, chat and message ID')
            }
            const { store, namespace } = registry.getStorage()
            return bindWorkflow(store, JSON.stringify([namespace, key, name]), source.messageId, checkActive)
        },
        waitFor: (options = {}) => traceSpan('conversation', () => collect(async text => text, options)),
        async waitForReaction(messageId, options = {}) {
            if (typeof messageId !== 'string' || !messageId.trim()) throw new TypeError('Expected a reaction target message ID')
            return traceSpan('conversation', () => collect(async text => text, options, undefined, messageId))
        },
        ask: (prompt, schema, options = {}) => traceSpan('conversation', () => collect(text => schema.parseAsync(text), options, prompt)),
        cancel: session.close,
    })
}

const handles = new WeakMap<object, Conversation>()
export function installConversation(ctx: AnyYabaiContext): void {
    Object.defineProperty(ctx, 'conversation', { configurable: true, get() {
        let handle = handles.get(ctx)
        if (!handle) handles.set(ctx, handle = create(ctx))
        return handle
    } })
}
export function finishConversation(ctx: AnyYabaiContext): void {
    handles.get(ctx)?.cancel()
    Object.defineProperty(ctx, 'conversation', { configurable: true, get() { throw new Error('Command has finished') } })
}
