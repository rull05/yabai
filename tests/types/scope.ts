import { Command, Yabai, t, type LifecycleVisibility } from '../../packages/yabai/src/index.js'

const root = new Command().name('admin').scope('group').as('global')
    .decorate('label', 'admin')
    .state('count', 0)
    .derive(() => ({ started: 1 }))
    .options({ limit: t.int().default(10) })
    .arguments({ target: t.string().required() })
    .resolve(ctx => ({ total: ctx.options.limit * ctx.started }))
    .authorize(ctx => ctx.total > 0)
    .mount(child => child.name('inner').as('scoped').decorate('extra', true)
        .mount(leaf => leaf.name('leaf').action(ctx => {
            const label: string = ctx.label
            const count: number = ctx.store.count
            const total: number = ctx.total
            const target: string = ctx.args.target
            const extra: boolean = ctx.extra
            const group: 'group' = ctx.kind
        }))
        .action(ctx => { const label: string = ctx.label }))
const visibility: 'global' = root.visibility
const mode: LifecycleVisibility = visibility
const nested = root.getSubcommands().inner.getSubcommands().leaf
nested.store.count++
// @ts-expect-error inherited state remains typed
nested.store.count = 'bad'
// @ts-expect-error direct mounts cannot bypass inherited declarations
root.mount(new Command().name('direct').scope('group').action('no'))
// @ts-expect-error invalid lifecycle visibility
new Command().as('application')
new Command().as('scoped').decorate('one', 1).mount(child => child.name('child')
    .mount(grandchild => grandchild.name('grandchild').action(ctx => {
        // @ts-expect-error scoped fields are not automatically re-exported
        ctx.one
    }))
    .action(ctx => { const one: number = ctx.one }))
new Command().as('global').decorate('shared', 1).mount(child => child.name('child')
    .decorate('local', true)
    .mount(grandchild => grandchild.name('grandchild').action(ctx => {
        const shared: number = ctx.shared
        // @ts-expect-error local child fields do not propagate
        ctx.local
    })))
new Command().as('global').decorate('label', 'a').mount(child => child.name('child')
    // @ts-expect-error inherited keys cannot be overwritten
    .decorate('label', 'b').action('ok'))
new Command().decorate('local', 1).mount(child => child.name('child').action(ctx => {
    // @ts-expect-error local parent fields are not inherited
    ctx.local
}))
declare const app: Yabai
app.group('admin', group => group.scope('group').state('count', 0)
    .mount(child => child.name('info').action(ctx => { ctx.store.count++ })))

const extension = new Command().state('requests', 0).decorate('service', 'moderation')
new Command().as('global').use(extension).mount(child => child.name('info').action(ctx => {
    ctx.store.requests++
    const service: string = ctx.service
}))
