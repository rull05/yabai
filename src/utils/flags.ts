import { Option, YabaiContext } from '../types/index.js'

export interface FlagOptionConfig<T = any> {
  type: Option<YabaiContext> | { parse(data: unknown): T }
  alias?: string
  default?: any
  required?: boolean
  description?: string
}

export const parseFlags = (
  query: string,
  flagDefinitions: Record<string, Option<any>>,
): {
  flags: Record<string, any>
  rest: string[]
  errors: string[]
} => {
  const args = query.split(/\s+/).filter(Boolean)
  const flags: Record<string, any> = {}
  const rest: string[] = []
  const errors: string[] = []
  const seenFlags = new Set<string>()

  const aliasMap = new Map<string, string>()
  Object.entries(flagDefinitions).forEach(([name, def]) => {
    if (def.meta.alias) {
      aliasMap.set(def.meta.alias, name)
    }
  })

  let i = 0
  while (i < args.length) {
    const arg = args[i]
    if (!arg) continue

    if (arg.startsWith('--')) {
      const flagName = arg.slice(2)
      const [key, rawValue] = flagName.split('=')
      let actualKey = key
      if (!key || !actualKey) continue
      if (aliasMap.has(key)) {
        actualKey = aliasMap.get(key)!
      }

      const def = flagDefinitions[actualKey]

      if (rawValue !== undefined) {
        flags[actualKey] = rawValue
        seenFlags.add(actualKey)
        i++
      } else {
        const nextArg = args[i + 1]
        if (nextArg && !nextArg.startsWith('-')) {
          flags[actualKey] = nextArg
          seenFlags.add(actualKey)
          i += 2
        } else {
          flags[actualKey] = true
          seenFlags.add(actualKey)
          i++
        }
      }
    } else if (arg.startsWith('-') && arg.length > 1 && !arg.startsWith('--')) {
      const flagChars = arg.slice(1).split('')

      for (let j = 0; j < flagChars.length; j++) {
        const char = flagChars[j]
        let actualKey = char
        if (!actualKey || !char) continue
        if (aliasMap.has(char)) {
          actualKey = aliasMap.get(char)!
        }

        const def = flagDefinitions[actualKey]

        const isLastChar = j === flagChars.length - 1

        if (!isLastChar) {
          flags[actualKey] = true
          seenFlags.add(actualKey)
        } else {
          const nextArg = args[i + 1]
          if (nextArg && !nextArg.startsWith('-')) {
            flags[actualKey] = nextArg
            seenFlags.add(actualKey)
            i++ // Skip the value
          } else {
            flags[actualKey] = true
            seenFlags.add(actualKey)
          }
        }
      }
      i++
    } else {
      rest.push(arg)
      i++
    }
  }

  return { flags, rest, errors }
}