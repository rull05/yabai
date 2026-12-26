import { isYabaiOption } from '../options.js'
import type { Option } from '../types/options.js'

const validName = (name: string) => /^[A-Za-z_][A-Za-z0-9_.-]*$/.test(name) && !['__proto__', 'constructor', 'prototype'].includes(name)
function ownEntries(value: unknown): [string, unknown][] {
    if (!value || typeof value !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) throw new TypeError('Expected a plain schema declaration')
    return Reflect.ownKeys(value).map(key => {
        const descriptor = Object.getOwnPropertyDescriptor(value, key)!
        if (typeof key !== 'string' || !descriptor.enumerable || !('value' in descriptor)) throw new TypeError('Schema declarations must contain own enumerable data properties')
        return [key, descriptor.value]
    })
}
export function modelEntries(value: unknown): [string, Option][] {
    return ownEntries(value).map(([name, schema]) => {
        if (!validName(name) || !isYabaiOption(schema)) throw new TypeError(`Invalid model: ${name}`)
        return [name, schema]
    })
}
export function mergeModels(existing: ReadonlyMap<string, Option>, entries: Iterable<[string, Option]>): ReadonlyMap<string, Option> {
    const merged = new Map(existing)
    for (const [name, schema] of entries) {
        if (merged.has(name)) throw new TypeError(`Duplicate model: ${name}`)
        merged.set(name, schema)
    }
    return merged
}
export function resolveModelEntries(models: ReadonlyMap<string, Option>, input: unknown): [string, Option][] {
    return ownEntries(input).map(([name, reference]) => {
        const schema = typeof reference === 'string' ? models.get(reference) : reference
        if (!isYabaiOption(schema)) throw new TypeError(typeof reference === 'string' ? `Unknown model: ${reference}` : `Invalid schema for ${name}`)
        return [name, schema]
    })
}
