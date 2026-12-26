import { performance } from 'node:perf_hooks'
import { Yabai, Command } from 'yabai'
const logger = { info() {}, warn() {}, error: console.error, trace() {}, debug() {}, child() { return this } }
const iterations = Number(process.env.ITERATIONS ?? 20000)
let ingress, sends = 0
const app = new Yabai({ transport: { name:'bench', identity:{id:'9@lid'}, async start(i){ingress=i}, async stop(){}, async sendText(){return{id:`out-${++sends}`}} } })
    .useLogger(logger).usePrefix('!').compile().prism().register(new Command().name('ping').action('pong'))
await app.run()
try {
    const start = performance.now()
    for (let i=0;i<iterations;i++) await ingress.receive({id:`in-${i}`,chatId:'1@lid',sender:{id:'1@lid'},text:'!ping'})
    console.log({iterations,sends,elapsedMs:performance.now()-start})
    if(sends!==iterations) throw new Error('Unexpected reply count')
} finally { await app.stop() }
