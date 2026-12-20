import type { Option } from '../types/index.js'

const NUMBER = /^-(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i
const BOOLEAN = /^(?:true|false|yes|no|1|0|on|off)$/i
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

export const parseFlags = (
  query: string,
  flagDefinitions: Record<string, Option>,
): {
  flags: Record<string, string | boolean>
  rest: string[]
  errors: string[]
} => {
  const args = query.split(/\s+/).filter(Boolean)
  const flags: Record<string, string | boolean> = Object.create(null)
  const rest: string[] = []
  const errors: string[] = []
  const aliasMap = new Map<string, string>()

  for (const [name, def] of Object.entries(flagDefinitions)) {
    const alias = def.meta.alias
    if (alias && alias !== name) {
      if (aliasMap.has(alias) || Object.hasOwn(flagDefinitions, alias)) errors.push(`Duplicate flag alias: ${alias}`)
      else aliasMap.set(alias, name)
    }
  }

  const resolve = (key: string) => aliasMap.get(key) ?? key
  const definition = (name: string) => Object.hasOwn(flagDefinitions, name) ? flagDefinitions[name] : undefined
  const write = (key: string, value: string | boolean) => {
    const name = resolve(key)
    if (!name || UNSAFE_KEYS.has(name) || UNSAFE_KEYS.has(key)) {
      errors.push(`Invalid flag: ${key}`)
      return
    }
    if (!definition(name)) {
      errors.push(`Unknown flag: ${key}`)
      return
    }
    if (value === true && definition(name)?.type !== 'boolean') {
      errors.push(`Missing value for --${name}`)
      return
    }
    flags[name] = value
  }

  const readValue = (name: string, index: number): [string | boolean, number] => {
    const next = args[index + 1]
    const def = definition(resolve(name))
    if (next === undefined || next === '--') return [true, index]
    if (def?.type === 'boolean') return BOOLEAN.test(next) ? [next, index + 1] : [true, index]
    if (!next.startsWith('-') || NUMBER.test(next)) return [next, index + 1]
    return [true, index]
  }

  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (arg === '--') {
      for (let j = i + 1; j < args.length; j++) rest.push(args[j])
      break
    }
    if (arg.startsWith('--')) {
      const flag = arg.slice(2)
      const equals = flag.indexOf('=')
      if (equals >= 0) {
        write(flag.slice(0, equals), flag.slice(equals + 1))
      } else {
        const [value, nextIndex] = readValue(flag, i)
        write(flag, value)
        i = nextIndex
      }
    } else if (arg.startsWith('-') && arg.length > 1 && !NUMBER.test(arg)) {
      const body = arg.slice(1)
      const equals = body.indexOf('=')
      const keys = equals < 0 ? body : body.slice(0, equals)
      if (!keys) { errors.push(`Invalid flag: ${arg}`); continue }
      for (let j = 0; j < keys.length; j++) {
        const key = keys[j]
        if (j < keys.length - 1) {
          write(key, true)
        } else if (equals >= 0) {
          write(key, body.slice(equals + 1))
        } else {
          const [value, nextIndex] = readValue(key, i)
          write(key, value)
          i = nextIndex
        }
      }
    } else {
      rest.push(arg)
    }
  }

  return { flags, rest, errors }
}
