import { performance } from 'node:perf_hooks'
import type { AnyYabaiContext } from '../types/index.js'
import { ExecutionError, stop, type ExecutionControl } from './control.js'

export type RateLimitScope = 'sender' | 'chat' | 'global'
export interface RateLimitOptions {
    duration: number
    limit: number
    scope: RateLimitScope
    /** Maximum active identity buckets per application and policy. */
    maxKeys?: number
    /** Reply on limit denial; omit for silent denial. */
    response?: string
}
export type CooldownOptions = Omit<RateLimitOptions, 'limit'>
export type RatePolicy = Readonly<Required<Omit<RateLimitOptions, 'response'>> & Pick<RateLimitOptions, 'response'>>
interface Bucket { expires: number; count: number }
type Buckets = Map<string, Bucket>
// A declaration shared through composition/mounting shares its quota within an app only.
const applicationPolicies = new WeakMap<object, WeakMap<RatePolicy, Buckets>>()

export function createRatePolicy(options: RateLimitOptions): RatePolicy {
    if (!options || typeof options !== 'object') throw new ExecutionError('INVALID_POLICY', 'Invalid rate-limit configuration')
    const { duration, limit, scope, maxKeys = 10_000, response } = options
    if (!Number.isSafeInteger(duration) || duration <= 0 || duration > 2_147_483_647 ||
        !Number.isSafeInteger(limit) || limit <= 0 || !Number.isSafeInteger(maxKeys) || maxKeys <= 0 ||
        !['sender', 'chat', 'global'].includes(scope) || (response !== undefined && typeof response !== 'string')) {
        throw new ExecutionError('INVALID_POLICY', 'Invalid rate-limit configuration')
    }
    return Object.freeze({ duration, limit, scope, maxKeys, response })
}

function identity(policy: RatePolicy, context: AnyYabaiContext): string {
    if (policy.scope === 'global') return '*'
    const id = policy.scope === 'sender' ? context.sender?.jid || context.sender?.lid : context.chat?.id
    if (typeof id !== 'string' || !id) throw new ExecutionError('POLICY_IDENTITY', `Missing ${policy.scope} identity`)
    return id
}

/** Fixed window admission; all applicable policies are checked and charged in one synchronous transaction. */
export function admitPolicies(policies: readonly RatePolicy[], context: AnyYabaiContext): ExecutionControl | undefined {
    if (!policies.length) return
    const app = context.yabai
    let appPolicies = applicationPolicies.get(app)
    if (!appPolicies) applicationPolicies.set(app, appPolicies = new WeakMap())
    const now = performance.now()
    const pending: { buckets: Buckets; key: string; bucket: Bucket }[] = []
    for (const policy of new Set(policies)) {
        const key = identity(policy, context)
        let buckets = appPolicies.get(policy)
        if (!buckets) appPolicies.set(policy, buckets = new Map())
        // Fixed duration and monotonic insertion order: expired entries form a prefix.
        for (const [id, bucket] of buckets) {
            if (bucket.expires > now) break
            buckets.delete(id)
        }
        const old = buckets.get(key)
        if (old && old.count >= policy.limit) return stop(policy.response)
        // Never evict an active identity to admit another (would permit quota bypass).
        if (!old && buckets.size >= policy.maxKeys) throw new ExecutionError('POLICY_CAPACITY', 'Rate-limit identity capacity reached')
        pending.push({ buckets, key, bucket: old ? { expires: old.expires, count: old.count + 1 } : { expires: now + policy.duration, count: 1 } })
    }
    for (const { buckets, key, bucket } of pending) buckets.set(key, bucket)
}
