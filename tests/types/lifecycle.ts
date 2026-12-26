import { Command, t, stop, skip, ExecutionError, type ExecutionOutcome, type GuardResult } from '../../packages/yabai/src/index.js'

const command = new Command().name('run').scope('group')
    .state('count', 0)
    .options({ limit: t.int().required() })
    .guard(ctx => {
        const kind: 'group' = ctx.kind
        // @ts-expect-error inherited guards do not receive leaf-specific store or validated data
        ctx.store.count
        // @ts-expect-error no validation has happened
        ctx.options.limit
        return ctx.sender.isAdmin() || stop('denied')
    })
    .resolve(ctx => ({ total: ctx.options.limit * 2 }))
    .authorize(async ctx => {
        const count: number = ctx.store.count
        const total: number = ctx.total
        return count < total || skip()
    })
    .rateLimit({ duration: 5000, limit: 3, scope: 'sender' })
    .cooldown({ duration: 1000, scope: 'chat' })
    .onFinally((ctx, outcome) => {
        const typed: ExecutionOutcome = outcome
        const maybe: number | undefined = ctx.total
        // @ts-expect-error finalization may occur before resolve
        const total: number = ctx.total
        if (outcome.kind === 'failed') {
            const err: Error = outcome.error
            if (err instanceof ExecutionError) {
                const code: string = err.code
            }
        }
    })
    .action(() => stop())

const result: GuardResult = stop('denied')
new Command().guard(ctx => {
    if (ctx.kind === 'group') { const kind: 'group' = ctx.kind }
    else { const kind: 'private' = ctx.kind }
    return true
})
// @ts-expect-error guards cannot silently permit by returning undefined
new Command().guard(() => {})
// @ts-expect-error arbitrary strings are not guard decisions
new Command().authorize(() => 'yes')
// @ts-expect-error invalid rate limit scope
new Command().rateLimit({ duration: 1000, limit: 1, scope: 'user' })
// @ts-expect-error rate limit requires limit
new Command().rateLimit({ duration: 1000, scope: 'chat' })
const composed = new Command().derive(ctx => ctx.text ? { count: 1 } : stop())
    .resolve(ctx => ctx.count > 0 ? { label: 'ok' } : skip())
    .action(ctx => {
        const count: number = ctx.count
        const label: string = ctx.label
    })
const parent = new Command().mount(new Command().name('child').action('ok'))
// @ts-expect-error a mounted tree cannot be composed as an extension
new Command().use(parent)
new Command().derive(() => stop()).action(ctx => {
    // @ts-expect-error a control-only derive adds no context fields
    ctx.arbitraryField
})
