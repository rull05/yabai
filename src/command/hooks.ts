import type { AnyYabaiContext, HookContainer, HookStore, MaybeArray } from '../types/index.js'
import { isPlainObject, normalizeArray } from '../utils/index.js'


export const SUB_HOOK_EVENTS: ReadonlySet<string> = new Set(['arguments', 'resolve', 'options'])

/**
 * Wraps raw function(s) into HookContainer(s).
 */
export function createHookContainers(
  fn: MaybeArray<Function>,
  subType?: HookContainer['subType'],
  priority = 0,
): HookContainer[] {
  return normalizeArray(fn)
    .filter((f): f is Function => typeof f === 'function')
    .map((f) => (subType ? { fn: f, subType, priority } : { fn: f, priority }))
}

/**
 * Merges the result of a beforeHandle hook into context based on its subtype.
 */
export function mergeHookResult(
  context: AnyYabaiContext,
  result: Record<string, unknown>,
  subType: HookContainer['subType'],
): void {
  switch (subType) {
    case 'resolve': {
      for (const key in result) {
        const value = result[key]
        const existing = (context as Record<string, unknown>)[key]
        if (isPlainObject(value) && isPlainObject(existing)) {
          Object.assign(existing as object, value)
        } else {
          Object.assign(context, { [key]: value })
        }
      }
      break
    }
    case 'options': {
      if (!context.options) context.options = {}
      Object.assign(context.options, result.options)
      break
    }
    case 'arguments': {
      if (!context.args) context.args = []
      Object.assign(context.args, result.args)
      break
    }
  }
}

export const PRIORITY = {
    DERIVE: 1,
    OPTIONS: 2,
    ARGUMENTS: 3,
    RESOLVE: 4,
    BEFORE_ACTION: 5,
} as const
