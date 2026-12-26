import { Command, Yabai, t, type TransportAdapter, type ExecutionMode, type ExecutionPlanInfo } from '../../packages/yabai/src/index.js'
export const command = new Command().name('wrap').arguments({ value: t.int().required() })
    .wrap(async (ctx, next) => {
        const value: number = ctx.args.value
        // @ts-expect-error wrapper context retains validated schema types
        const invalid: string = ctx.args.value
        return await next()
    }).action(({ args }) => args.value)
const info: ExecutionPlanInfo = command.getExecutionPlanInfo()
// @ts-expect-error stages are readonly
info.stages.push('guard')
declare const transport: TransportAdapter
export const app = new Yabai({ transport }).state('count', 0).compile().command('count', seed => seed.action(({ store }) => ++store.count))
const mode: ExecutionMode = app.executionMode
// @ts-expect-error invalid engine
app.useExecutionMode('jit')
