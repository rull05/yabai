import { MaybeArray, HookStore, Option } from "../types/index.js"

export * from './converter.js'
export * as qrcode from './qrcode-terminal.js'

export const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

export function mergePattern(
  base?: RegExp | string | null,
  ...aliases: (RegExp | string | null | undefined)[]
): RegExp | undefined {
  const sources: string[] = []

  const pushSource = (p?: RegExp | string | null) => {
    if (p == null) return
    if (p instanceof RegExp) {
      let src = p.source
      if (src.startsWith('^')) src = src.slice(1)
      if (src.endsWith('$')) src = src.slice(0, -1)
      if (src.length > 0) sources.push(src)
      return
    }
    sources.push(esc(String(p)))
  }

  pushSource(base)
  for (const a of aliases) pushSource(a)

  if (sources.length === 0) return undefined

  const uniq = Array.from(new Set(sources))
  const body = uniq.map((s) => `(?:${s})`).join('|')

  const flagSet = new Set<string>()
  const addFlagsFrom = (p?: RegExp | string | null) => {
    if (p instanceof RegExp) {
      for (const f of p.flags) flagSet.add(f)
    }
  }

  addFlagsFrom(base)
  for (const a of aliases) addFlagsFrom(a)
  flagSet.delete('g')
  flagSet.delete('y')

  const flags = Array.from(flagSet).join('')

  return new RegExp(`^(?:${body})$`, flags)
}

export const normalizeArray = <T>(val?: MaybeArray<T>): T[] =>
  val == null ? [] : Array.isArray(val) ? val : [val]

// Source - https://stackoverflow.com/a
// Posted by motis10
// Retrieved 2025-11-18, License - CC BY-SA 3.0

export function isUrlValid(userInput: string) {
  var res = userInput.match(
    /(http(s)?:\/\/.)?(www\.)?[-a-zA-Z0-9@:%._\+~#=]{2,256}\.[a-z]{2,6}\b([-a-zA-Z0-9@:%_\+.~#?&//=]*)/g,
  )
  if (res == null) return false
  else return true
}

export function parseMention(text?: string) {
  if (!text) return []
  const regex = /@(\d{3,20})/g
  const results = []
  let match

  while ((match = regex.exec(text)) !== null) {
    const num = match[1]
    results.push(`${num}@s.whatsapp.net`)
  }

  return results
}
export const mergeHooks = (a: Partial<HookStore>, b: Partial<HookStore>): HookStore => {
  return {
    beforeHandle: [...(a.beforeHandle ?? []), ...(b.beforeHandle ?? [])],
    afterHandle: [...(a.afterHandle ?? []), ...(b.afterHandle ?? [])],
    error: [...(a.error ?? []), ...(b.error ?? [])],
    resolve: [...(a.resolve ?? []), ...(b.resolve ?? [])],
    options: [...(a.options ?? []), ...(b.options ?? [])],
    arguments: [...(a.arguments ?? []), ...(b.arguments ?? [])],
    hears: [...(a.hears ?? []), ...(b.hears ?? [])],
  }
}

export const isPlainObject = (v: unknown): v is Record<string, unknown> => {
  if (typeof v !== 'object' || v === null) return false
  const prototype = Object.getPrototypeOf(v)
  return prototype === Object.prototype || prototype === null
}

export const mergeDeep = <T extends Record<string, unknown>>(a: T, b: Partial<T>): T => {
  const result: Record<string, unknown> = { ...a }

  for (const key of Object.keys(b)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue
    const av = a[key]
    const bv = b[key]

    if (bv === undefined) continue

    if (isPlainObject(av) && isPlainObject(bv)) {
      result[key] = mergeDeep(av, bv)
    } else {
      result[key] = bv
    }
  }

  return result as T
}

export function mergeMeta<T extends Record<string, any>>(base: T, next: Partial<T>): T {
  const out: any = { ...base }

  for (const key of Object.keys(next)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue
    const a = base[key]
    const b = next[key]!

    if (b === undefined) continue

    // @ts-ignore
    if (a instanceof Map && b instanceof Map) {
      out[key] = new Map([...a, ...b])
      continue
    }

    // @ts-ignore
    if (a instanceof Set && b instanceof Set) {
      out[key] = new Set([...a, ...b])
      continue
    }

    if (isPlainObject(a) && isPlainObject(b)) {
      out[key] = mergeMeta(a, b)
      continue
    }

    out[key] = b
  }

  return out
}

export const humanizeArray = (names: Array<string>, lastSeparator = 'or') => {
  if (names.length <= 2) {
    return names.join(` ${lastSeparator} `)
  }
  return `${names.slice(0, -1).join(', ')} ${lastSeparator} ${names.at(-1)}`
}

export const isYabaiOption = (obj: any): obj is Option<any> => {
  return (
    obj &&
    (typeof obj === 'object' || typeof obj === 'function') &&
    'validate' in obj &&
    typeof obj.validate === 'function' &&
    '~Value' in obj &&
    obj['~Value'] === null
  )
}

export function isPromise<T = unknown>(value: any): value is Promise<T> {
  return (
    value !== null &&
    (typeof value === 'object' || typeof value === 'function') &&
    typeof value.then === 'function'
  )
}

export function maybeAwait<T>(value: T | Promise<T>): Promise<T> {
  return isPromise(value) ? value : Promise.resolve(value)
}