import { YabaiMessage } from '../message/message.js'
import { isPlainObject } from '../utils/index.js'
import type { YabaiCommandScope } from '../types/index.js'

// Instance fields cannot be discovered from the prototype until a message exists.
const RESERVED = new Set([
    'webMessage', 'message', 'chat', 'sender', 'key', 'quoted', 'msg', 'mimetype',
    'type', 'mentions', 'isViewonce', 'text', 'kind', '_conn', '_yabai',
    'used', 'match', 'args', 'query', 'subcommand', 'conn', 'command', 'yabai',
    'conversation', 'signal', 'redirect', 'store', 'options', 'subcommands', 'result', '__proto__', 'prototype', 'constructor',
])

export function assertContextKey(key: PropertyKey): asserts key is string {
    if (typeof key !== 'string' || !key || RESERVED.has(key) || key in YabaiMessage.prototype) {
        throw new TypeError(`Reserved context key: ${String(key)}`)
    }
}

export function assertNewKeys(target: object, keys: readonly PropertyKey[], label: string): void {
    for (const key of keys) {
        if (typeof key !== 'string' || !key || key === 'prototype' || key in Object.prototype || key in target) {
            throw new TypeError(`Duplicate or unsafe ${label} key: ${String(key)}`)
        }
    }
}

/** Validate all keys before extending; never overwrite message methods or earlier results. */
export function extendContext(context: object, result: unknown): void {
    if (!isPlainObject(result)) throw new TypeError('Context extensions must return a plain object')
    const keys = Reflect.ownKeys(result).filter(key => Object.prototype.propertyIsEnumerable.call(result, key))
    for (const key of keys) assertContextKey(key)
    assertNewKeys(context, keys, 'context')
    Object.assign(context, result)
}

export function assertScopeNarrowing(parent: YabaiCommandScope, child: YabaiCommandScope): void {
    if (child !== 'all' && child !== 'group' && child !== 'private') throw new TypeError('Invalid command scope')
    if (parent !== 'all' && parent !== child) throw new TypeError('Cannot widen or change command scope')
}
