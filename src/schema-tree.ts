import type { Option, Presence } from './types/options.js'

/** A declaration-only shape. No defaults, literal values, validators or transforms are exported. */
export type SchemaTree = Readonly<{
    type: string
    presence: Presence | 'unknown'
    async: boolean | 'unknown'
    alias?: string
    description?: string
    children?: readonly Readonly<{ name: string; schema: SchemaTree }>[]
    opaque?: true
}>
export type SchemaChildren = readonly (readonly [string, Option])[]
const shapes = new WeakMap<object, SchemaChildren>()
export function schemaChildren(schema: object): SchemaChildren | undefined { return shapes.get(schema) }
export function rememberSchemaChildren(schema: object, children?: SchemaChildren): void {
    if (children) shapes.set(schema, Object.freeze(children.map(([name, child]) => Object.freeze([name, child] as const))))
}
function own(value: unknown, key: string): unknown {
    if (!value || typeof value !== 'object') return undefined
    const d = Object.getOwnPropertyDescriptor(value, key)
    return d && 'value' in d ? d.value : undefined
}
export function describeSchemaTree(schema: Option): SchemaTree {
    let nodes = 0
    const visit = (value: Option, depth: number): SchemaTree => {
        if (++nodes > 10_000 || depth > 64) throw new RangeError('Schema description exceeds manifest limits')
        const type = own(value, 'type'), meta = own(value, 'meta'), presence = own(meta, 'presence'), asynchronous = own(value, 'async')
        const alias = own(meta, 'alias'), description = own(meta, 'description')
        const children = schemaChildren(value)
        const known = typeof type === 'string' && (presence === 'optional' || presence === 'required' || presence === 'default')
        return Object.freeze({
            type: typeof type === 'string' ? type : 'opaque',
            presence: presence === 'optional' || presence === 'required' || presence === 'default' ? presence : 'unknown',
            async: typeof asynchronous === 'boolean' ? asynchronous : 'unknown',
            ...(typeof alias === 'string' ? { alias } : {}),
            ...(typeof description === 'string' ? { description } : {}),
            ...(children ? { children: Object.freeze(children.map(([name, child]) => Object.freeze({ name, schema: visit(child, depth + 1) }))) } : {}),
            ...(!known || type === 'custom' || type === 'standard' || !children && ['array', 'tuple', 'object', 'record', 'union', 'intersection', 'nullable', 'transform', 'json', 'refinement'].includes(typeof type === 'string' ? type : '') ? { opaque: true as const } : {}),
        })
    }
    return visit(schema, 0)
}
