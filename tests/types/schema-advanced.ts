import { Command, Yabai, YabaiPlugin, t, type InferInput, type InferOption, type StandardSchema, type TransportAdapter, type StructuredOption } from '../../packages/yabai/src/index.js'

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false
type Assert<T extends true> = T
export const payload = t.object({ name: t.string().required(), count: t.int().default(1), tags: t.array(t.string().required()).default([]), nullable: t.nullable(t.string()).required() }).required()
type Payload = Assert<Equal<InferOption<typeof payload>, { name: string; count: number; tags: string[]; nullable: string | null }>>
type Input = InferInput<typeof payload>
const input: Input = { name: 'a', nullable: null, count: '3' }
// @ts-expect-error required object property is missing
const invalidInput: Input = { name: 'a' }
// @ts-expect-error structured default must match input type
payload.default({ name: 1, nullable: null })
export const transformed = t.transform(t.int().required(), n => `${n}`)
type A = Assert<Equal<InferInput<typeof transformed>, string | number>>
type B = Assert<Equal<InferOption<typeof transformed>, string>>
type C = Assert<Equal<InferOption<ReturnType<typeof transformed.optional>>, string | undefined>>
const tuple = t.tuple(t.int().required(), t.literal('a','b').required()).required()
type D = Assert<Equal<InferOption<typeof tuple>, [number, 'a' | 'b']>>
const union = t.union(t.int(), t.literal('auto')).required()
type E = Assert<Equal<InferOption<typeof union>, number | 'auto'>>
const intersection = t.intersect(t.int().min(1), t.int().max(5)).required()
type F = Assert<Equal<InferOption<typeof intersection>, number>>
const asyncSchema = t.transformAsync(t.int().required(), async n => ({ n }))
const checked: Promise<{n: number}> = asyncSchema.parseAsync('1')
const external: StandardSchema<string, number> = { '~standard': { version: 1, vendor: 'test', validate: value => ({ value: Number(value) }) } }
export const standard = t.standard(external).required()
type G = Assert<Equal<InferInput<typeof standard>, string>>
type H = Assert<Equal<InferOption<typeof standard>, number>>
// @ts-expect-error constructors cannot forge required presence
new (null as unknown as typeof StructuredOption)<string, string, 'required'>(false, () => ({ success: true, value: 'x', errors: [] }))
const base = new Command().model({ limit: t.int().default(10), payload: t.json(payload), mode: t.literal('a','b').required() })
export const command = new Command().use(base).name('run').arguments({ mode: 'mode' }).options({ limit: 'limit', data: 'payload' }).action(({ args, options }) => {
    const limit: number = options.limit
    const mode: 'a' | 'b' = args.mode
    const name: string = options.data.name
    return name
})
// @ts-expect-error unknown model
base.options({ x: 'unknown' })
// @ts-expect-error duplicate model
base.model({ limit: t.string() })
// @ts-expect-error duplicate model in explicit composition
base.use(new Command().model({ limit: t.int() }))
new Command().as('global').model({ limit: t.int().required() }).mount(child => child.name('child').mount(leaf => leaf.name('leaf').options({ limit: 'limit' }).action(({ options }) => { const n: number = options.limit; return n })))
new Command().model({ private: t.string() }).mount(child => child.name('child')
    // @ts-expect-error local model cannot leak to children
    .options({ x: 'private' }).action('ok'))
export const models = new YabaiPlugin({ name: 'models' }).model({ limit: t.int().default(10), payload: t.json(payload) })
export const feature = new YabaiPlugin({ name: 'feature' }).use(models).command('search', seed => seed.options({ limit: 'limit' }).action(({ options }) => { const n: number = options.limit; return n }))
declare const transport: TransportAdapter
export const app = new Yabai({ transport }).use(models).use(feature).model({ mode: t.literal('a','b').required() }).command('run', seed => seed.options({ mode: 'mode', payload: 'payload' }).action(({ options }) => { const mode: 'a'|'b' = options.mode; return options.payload.name }))
// @ts-expect-error incompatible model in plugin composition
app.use(new YabaiPlugin({ name: 'bad' }).model({ mode: t.int() }))
const macro = new Command().model({ limit: t.int().default(7) }).macro({ quota: () => ({ options: { limit: 'limit' } }) })
new Command().use(macro).configure({ quota: true }).action(({ options }) => { const limit: number = options.limit; return limit })
// @ts-expect-error macro refers to an unavailable model
new Command().macro({ invalid: () => ({ options: { count: 'missing' } }) })
