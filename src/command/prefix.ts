import { EMPTY_STRING } from '../index.js'
import type { MaybeArray } from '../types/index.js'

export interface PrefixCache {
  key: string
  result: readonly string[]
}

export const NO_PREFIX_LIST = Object.freeze(['']) as unknown as string[]

/**
 * Flattens and filters prefix input into a clean string array.
 */
export function normalizePrefixes(input: MaybeArray<string> | undefined | false): string[] {
  if (input === false) return NO_PREFIX_LIST as string[]
  if (input == null) return []
  if (Array.isArray(input)) return input.filter((x): x is string => typeof x === 'string')
  if (typeof input === 'string') return [input]
  return []
}

/**
 * Sorts prefixes longest-first so the first match is always the most specific.
 */
export function sortPrefixesDesc(list: string[]): string[] {
  const filtered = list.filter((p) => p !== EMPTY_STRING)
  filtered.sort((a, b) => b.length - a.length)
  return filtered
}

/**
 * Builds a stable cache key from prefix input.
 */
export function buildPrefixCacheKey(input: MaybeArray<string>): string {
  return Array.isArray(input) ? input.join('\u0000') : String(input)
}