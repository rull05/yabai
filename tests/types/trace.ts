import { Yabai, type TraceEvent, type TraceOptions, type TraceStage, type TraceStats } from '../../packages/yabai/src/index.js'

declare const app: Yabai
const options: TraceOptions = { sampleRate: 0.1, maxSpans: 100, maxPendingObservers: 10 }
const traced = app.trace(trace => trace
    .onAction(event => {
        const duration: number = event.duration
        const stage: TraceStage = event.stage
        // @ts-expect-error trace events are immutable
        event.duration = 0
        // @ts-expect-error message contents are not exposed
        event.message
        void duration; void stage
    })
    .onValidation(async (event: TraceEvent) => { void event.status })
    .onContext(() => {})
    .onSlowCommand(100, () => {})
    .on('metadata', () => {}), options)
const stats: TraceStats | undefined = traced.getTraceStats()
void stats
// @ts-expect-error stage must be a known stage
app.trace(trace => trace.on('unknown', () => {}))
// @ts-expect-error sample rate must be numeric
app.trace(() => {}, { sampleRate: 'all' })
export const tracedApp = traced.disableTrace()
