/** Group context requirements. A basic declaration is a contract, not a security override. */
export type ContextRequirement = 'basic' | 'groupMetadata'
export type ContextMode = 'eager' | 'prism'
export type ContextRequirementInfo = Readonly<{
    requirement: ContextRequirement
    reason: 'explicit' | 'inherited' | 'lifecycle' | 'constant' | 'unknown'
}>

const constants = new WeakSet<Function>()
const inference = new WeakMap<Function, boolean>()

/** Only framework-owned string actions are trusted without inspecting source. */
export function constantAction<T extends string>(value: T): () => Promise<T> {
    const action = async () => value
    constants.add(action)
    return action
}

/** Deliberately tiny source grammar: a parameterless arrow returning a plain string literal.
 * No arbitrary expressions, aliases, parameters, calls, templates or escape parsing.
 * Function source is never executed, and unknown/bound/native callbacks fall back to full context.
 */
export function isContextFreeAction(action: unknown): boolean {
    if (typeof action !== 'function') return false
    if (constants.has(action)) return true
    const cached = inference.get(action)
    if (cached !== undefined) return cached
    let result = false
    try {
        const source = Function.prototype.toString.call(action)
        result = source.length <= 4096 && /^(?:async\s+)?\(\s*\)\s*=>\s*(?:'[^'\\\r\n]*'|"[^"\\\r\n]*")\s*$/.test(source)
    } catch { /* unknown callback */ }
    inference.set(action, result)
    return result
}

export class ContextUnavailableError extends Error {
    readonly code = 'CONTEXT_UNAVAILABLE'
    constructor(public readonly field: string) {
        super(`Group context field ${field} is unavailable; declare requires('groupMetadata')`)
        this.name = 'ContextUnavailableError'
    }
}
