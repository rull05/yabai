import { performance } from 'node:perf_hooks'
import assert from 'node:assert/strict'
import { Command, t } from '../dist/index.js'
const payload = t.object({ items: t.array(t.object({ id: t.int().required(), active: t.boolean().required() }).required()).required(), limit: t.int().default(10) }).required()
const sample = { items: [{ id: '1', active: 'yes' }, { id: 2, active: false }, { id: '3', active: 'true' }] }
const json = JSON.stringify(sample)
const jsonSchema = t.json(payload)
const asyncSchema = t.refineAsync(payload, async value => value.items.length > 0)
const median = xs => [...xs].sort((a,b)=>a-b)[Math.floor(xs.length/2)]
const parseWork = [ ['structured', () => payload.parse(sample), false], ['json', () => jsonSchema.parse(json), false], ['async-refinement', () => asyncSchema.parseAsync(sample), true] ]
console.log(`Node ${process.version}; median of 5 rounds, 10000 parses/dispatches per round; synthetic workload, no network`)
for (const [name, fn, async] of parseWork) {
    const samples = []
    for (let i=0;i<1000;i++) { if (async) await fn(); else fn() }
    for (let round=0;round<5;round++) {
        const start=performance.now()
        for (let i=0;i<10000;i++) { if (async) await fn(); else fn() }
        samples.push((performance.now()-start)/10000)
    }
    console.log(JSON.stringify({ workload:name, medianMs:+median(samples).toFixed(6) }))
}
const message = () => ({ text: '!run --payload='+json, kind:'private', sender:{id:'test'}, chat:{id:'chat'}, mentions:[], key:{id:'bench'}, clone(overrides={}){return {...this,...overrides}} })
const conn = {logger:{warn(){},error({err}){throw err}}}
let calls=0
const action=ctx=>{assert.equal(ctx.options.payload.items[0].id,1);calls++}
const commands=[ ['direct',new Command().name('run').options({payload:jsonSchema}).action(action)], ['named',new Command().name('run').model({payload:jsonSchema}).options({payload:'payload'}).action(action)] ]
const samples=[[],[]]
for (const [,cmd] of commands) for(let i=0;i<1000;i++) await cmd.handle({},message(),conn,'!')
for(let round=0;round<5;round++) for(let j=0;j<2;j++) {
    const index=(round+j)%2, cmd=commands[index][1], start=performance.now()
    for(let i=0;i<10000;i++) await cmd.handle({},message(),conn,'!')
    samples[index].push((performance.now()-start)/10000)
}
for(let i=0;i<2;i++) console.log(JSON.stringify({workload:commands[i][0],dispatchMedianMs:+median(samples[i]).toFixed(6)}))
assert.equal(calls,102000)
