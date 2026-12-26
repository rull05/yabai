import { Command, Yabai, YabaiPlugin, type SchedulerStats, type ConcurrencyOptions } from '../../packages/yabai/src/index.js'

declare const app: Yabai
const policy: ConcurrencyOptions = { limit: 2, scope: 'chat', strategy: 'queue', maxQueue: 10 }
export const scheduled = new Command().name('run').concurrency(policy).timeout(2000)
    .action(({ signal }) => {
        const abort: AbortSignal = signal
        abort.throwIfAborted()
        return 'ok'
    })
    .onFinally((ctx, outcome) => { const signal: AbortSignal = ctx.signal; void signal; void outcome })
const plugin = new YabaiPlugin({ name: 'scheduler' }).extend(seed => seed.macro({ limited: () => ({ concurrency: policy, timeout: 1000 }) }))
export const scheduledApp = app.scheduler({ limit: 32, maxQueue: 128, shutdown: 'cancel' }).use(plugin)
    .command('run', seed => seed.configure({ limited: true }).action(ctx => {
        // @ts-expect-error signal is readonly
        ctx.signal = new AbortController().signal
        return ctx.signal.aborted ? 'cancelled' : 'ok'
    }))
const stats: SchedulerStats | undefined = scheduledApp.getSchedulerStats()
void stats
// @ts-expect-error invalid scope
new Command().concurrency({ limit: 2, scope: 'unknown' })
// @ts-expect-error invalid strategy
new Command().concurrency({ limit: 2, scope: 'chat', strategy: 'unbounded' })
// @ts-expect-error invalid timeout
new Command().timeout('5s')
// @ts-expect-error signal is reserved
new Command().decorate('signal', 1)
// @ts-expect-error invalid shutdown mode
app.scheduler({ shutdown: 'kill' })
