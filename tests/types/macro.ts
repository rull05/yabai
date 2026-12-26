import { Command, t, stop, type MacroConfig } from '../../packages/yabai/src/index.js'

const security = new Command().scope('group').macro({
    adminOnly: (enabled: boolean) => ({
        guard: ({ sender }) => !enabled || sender.isAdmin(),
    }),
    cooldown: (duration: number) => ({ cooldown: { duration, scope: 'sender' } }),
})
const models = new Command().macro({
    pagination: (limit: number) => ({
        options: { limit: t.int().default(limit) },
        state: { count: 0 },
        decorator: { label: 'page' as string },
        derive: () => ({ timestamp: Date.now() }),
        resolve: async () => ({ ready: true as boolean }),
    }),
    target: () => ({ arguments: { target: t.string().required() } }),
}).macro({
    list: (limit: number) => ({ configure: { pagination: limit, target: true }, tags: ['list'] }),
})
const command = new Command().use(security).use(models).name('list')
    .configure({ adminOnly: true, cooldown: 5000, list: 20 })
    .action(ctx => {
        const group: 'group' = ctx.kind
        const target: string = ctx.args.target
        const limit: number = ctx.options.limit
        const label: string = ctx.label
        const timestamp: number = ctx.timestamp
        const ready: boolean = ctx.ready
        ctx.store.count++
        // @ts-expect-error state remains typed
        ctx.store.count = 'bad'
    })
const config: MacroConfig<typeof models['~Macros']> = { list: 10 }
// @ts-expect-error invalid parameter
new Command().use(security).configure({ adminOnly: 'yes' })
// @ts-expect-error unknown name
new Command().use(security).configure({ unknown: true })
// @ts-expect-error additional unknown key
new Command().use(security).configure({ adminOnly: true, unknown: 1 })
// @ts-expect-error no fields are added merely by registering
models.action(ctx => ctx.label)
// @ts-expect-error duplicate decorated field
new Command().use(models).decorate('label', 1).configure({ pagination: 3 })
// @ts-expect-error reserved context field
new Command().macro({ bad: () => ({ decorator: { sender: 'bad' } }) }).configure({ bad: true })
// @ts-expect-error duplicate schema field
new Command().use(models).options({ limit: t.int() }).configure({ pagination: 3 })
// @ts-expect-error nested unknown macro name
models.macro({ bad: () => ({ configure: { missing: true } }) })
// @ts-expect-error nested parameter must match
models.macro({ bad: () => ({ configure: { pagination: 'bad' } }) })
// @ts-expect-error async macro factories are not supported
models.macro({ bad: async () => ({ state: { n: 1 } }) })
// @ts-expect-error unknown effect
models.macro({ bad: () => ({ decorator: { x: 1 }, typo: true }) })
new Command().macro({ conditional: (enabled: boolean) => enabled ? { decorator: { enabled: true } } : {} })
    .configure({ conditional: false }).action(ctx => {
        // @ts-expect-error conditional output is not guaranteed
        ctx.enabled
    })
new Command().macro({ login: () => ({ resolve: () => Math.random() > .5 ? stop() : { user: 'alice' } }) })
    .configure({ login: true }).action(ctx => { const user: string = ctx.user })
new Command().use(models).configure({ pagination: 5 }).as('global')
    .mount(child => child.name('child').action(ctx => { const n: number = ctx.options.limit; ctx.store.count++ }))
// Optional configs must not claim the effects exist.
new Command().use(models).configure(config).action(ctx => {
    // @ts-expect-error config may not select list
    ctx.args.target
})
const diamond = new Command().macro({ base: () => ({ state: { visits: 0 } }) })
    .macro({ a: () => ({ configure: { base: true } }), b: () => ({ configure: { base: true } }) })
diamond.configure({ a: true, b: true }).action(ctx => { ctx.store.visits++ })
const conflicting = new Command().macro({
    a: () => ({ state: { value: 1 } }),
    b: () => ({ state: { value: 'bad' } }),
})
// @ts-expect-error two different factories cannot claim the same state key
conflicting.configure({ a: true, b: true })
// @ts-expect-error explicit undefined is not a valid number parameter
new Command().use(models).configure({ pagination: undefined })
// @ts-expect-error incompatible macro definitions cannot be composed
new Command().macro({ item: (n: number) => ({}) }).use(new Command().macro({ item: (s: string) => ({}) }))
const common = new Command().macro({ ok: () => ({ guard: () => true }) })
new Command().use(common).use(common).configure({ ok: true })
new Command().use(models).as('global').mount(child => child.name('child')
    // @ts-expect-error macro definitions themselves are local; only expanded fields propagate
    .configure({ pagination: 1 }).action('ok'))
// @ts-expect-error nested explicit undefined cannot satisfy a required number parameter
models.macro({ bad: () => ({ configure: { pagination: undefined } }) })
new Command().use(models).configure({ list: 10 })
    .resolve(({ options }) => ({ doubled: options.limit * 2 }))
    .authorize(({ doubled }) => doubled > 0)
    .action(({ args, doubled }) => `${args.target}:${doubled}`)
