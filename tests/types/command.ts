import { Command, t, type InferContext, type YabaiSender, type YabaiMessageKind } from '../../packages/yabai/src/index.js'

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false
type Assert<T extends true> = T
const counter = new Command().name('counter')
    .state('count', 0)
    .state('cache', new Map<string, number>())
    .decorate('version', '1.4.0')
    .options({ increment: t.int().default(1) })
    .arguments({ word: t.string().required() })
    .derive(ctx => {
        const n: number = ctx.store.count
        const token: string | undefined = ctx.args[0]
        // @ts-expect-error flags are not available in derive
        ctx.options.increment
        // @ts-expect-error named args are not available in derive
        ctx.args.word
        return { started: Date.now() }
    })
    .derive(ctx => ({ elapsed: Date.now() - ctx.started }))
    .resolve(async ctx => ({ next: ctx.store.count + ctx.options.increment, title: ctx.args.word }))
    .resolve(ctx => ({ doubled: ctx.next * 2 }))
    .action(ctx => {
        ctx.store.count = ctx.next
        ctx.store.cache.set(ctx.title, ctx.elapsed)
        const text: string = ctx.version
        const number: number = ctx.doubled
        const tokens: string[] = ctx.args
        // @ts-expect-error state is mutable but typed
        ctx.store.count = 'no'
        // @ts-expect-error undeclared state
        ctx.store.missing
        return text
    })
    .onAfterAction(ctx => { const results: unknown[] = ctx.result })
    .onError((ctx, error) => {
        const count: number = ctx.store.count
        const possible: number | undefined = ctx.next
        const optional: number | undefined = ctx.options.increment
        const word: string | undefined = ctx.args.word
        const err: Error = error
        // @ts-expect-error resolution may have failed
        const next: number = ctx.next
        // @ts-expect-error validation may have failed
        const value: number = ctx.options.increment
    })
type Count = Assert<Equal<InferContext<typeof counter>['store']['count'], number>>
const directCount: number = counter.store.count
counter.store.count++
// @ts-expect-error cannot redeclare shared state
counter.state('count', 1)
// @ts-expect-error reserved context property
new Command().decorate('reply', 1)
// @ts-expect-error reserved result field
new Command().decorate('result', 1)
// @ts-expect-error reserved context property
new Command().derive(() => ({ store: 42 }))
// @ts-expect-error duplicate decorator and resolver
new Command().decorate('label', 'hi').resolve(() => ({ label: 42 }))
// @ts-expect-error duplicate dynamic field
new Command().derive(() => ({ tag: 'hi' })).derive(() => ({ tag: 'bye' }))
// @ts-expect-error duplicate across derive and resolve
new Command().resolve(() => ({ tag: 'hi' })).derive(() => ({ tag: 42 }))
// @ts-expect-error object prototype keys must not be used
new Command().state('__proto__', {})
const plugin = new Command().scope('group').state('limit', 10).decorate('plugin', true).derive(() => ({ tag: 'plugin' })).options({ enabled: t.boolean().default(true) })
const composed = new Command().state('count', 0).use(plugin).action(ctx => {
    const kind: 'group' = ctx.kind
    const limit: number = ctx.store.limit
    const flag: boolean = ctx.options.enabled
    const mentions: YabaiSender<YabaiMessageKind>[] = ctx.mentions
    ctx.store.count += limit
    return ctx.tag
})
// @ts-expect-error incompatible composition scopes
new Command().scope('private').use(plugin)
// @ts-expect-error duplicate state across composition
new Command().state('limit', 0).merge(plugin)
// @ts-expect-error duplicate extension fields across composition
new Command().derive(() => ({ plugin: false })).use(plugin)
// @ts-expect-error cannot widen scope after narrowing
composed.scope('all')
const child = new Command().name('child').scope('group').state('local', 0).action(() => 'ok')
const parent = new Command().scope('group').mount(child).action(ctx => {
    ctx.subcommands.child.store.local++
    return ctx.redirect(ctx.subcommands.child, { query: 'hello' })
})
const actualChild: typeof child = parent.getSubcommands().child
// @ts-expect-error incompatible child scope
new Command().scope('private').mount(child)
new Command().scope('group').mount(sub => sub.name('callback').action(ctx => { const k: 'group' = ctx.kind }))
new Command().action(ctx => {
    if (ctx.kind === 'group') { const kind: 'group' = ctx.kind }
    else { const kind: 'private' = ctx.kind }
    // @ts-expect-error redirects cannot replace trusted context
    ctx.redirect(child, { store: {} })
})
// @ts-expect-error cannot promise two store keys after registering only one
new Command().state(Math.random() > 0.5 ? 'first' : 'second', 1)
// @ts-expect-error symbol fields are not supported by context extensions
new Command().derive(() => ({ [Symbol()]: 1 }))
// @ts-expect-error collisions in any union branch are invalid
new Command().resolve(() => Math.random() > 0.5 ? { safe: 1 } : { store: 2 })
// @ts-expect-error the subcommand snapshot is read-only
parent.getSubcommands().child = child
new Command().onBeforeAction(() => {}, 10)
// @ts-expect-error a narrowed constructor type needs a matching runtime scope
new Command<'group'>()
new Command({ scope: 'group' }).action(ctx => { const k: 'group' = ctx.kind })
