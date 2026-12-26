import { Command, YabaiPlugin, Yabai, t, type InferOption, type InferInput, type TransportAdapter } from '../../packages/yabai/src/index.js'

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false
type Assert<T extends true> = T
export const variadic = t.variadic(t.int().required()).required()
export const rest = t.rest().default('')
type VariadicOutput = Assert<Equal<InferOption<typeof variadic>, number[]>>
type VariadicInput = Assert<Equal<InferInput<typeof variadic>, (string | number)[]>>
type RestOutput = Assert<Equal<InferOption<typeof rest>, string>>
const optional = t.variadic(t.string().required())
type OptionalOutput = Assert<Equal<InferOption<typeof optional>, string[] | undefined>>
// @ts-expect-error variadic defaults require array inputs
variadic.default('1')
// @ts-expect-error rest defaults require a string
rest.default(1)
export const search = new Command().name('search')
    .parser({ duplicateScalars: 'error', rejectExtraArguments: true })
    .model({ tags: t.array(t.string().required()).default([]) })
    .arguments({ query: t.string().required(), remaining: t.rest().default('') })
    .options({ tags: 'tags', verbose: t.boolean().default(false) })
    .action(({ args, options }) => {
        const query: string = args.query
        const remaining: string = args.remaining
        const tags: string[] = options.tags
        const verbose: boolean = options.verbose
        // @ts-expect-error tags are not scalar strings
        const bad: string = options.tags
        return query + remaining + tags.join(',') + verbose
    })
export const plugin = new YabaiPlugin({ name: 'parser-fixture' })
    .model({ nums: t.variadic(t.int().required()).required() })
    .command('sum', seed => seed.arguments({ numbers: 'nums' }).action(({ args }) => String(args.numbers.reduce((a, b) => a + b, 0))))
declare const transport: TransportAdapter
export const app = new Yabai({ transport }).use(plugin)
