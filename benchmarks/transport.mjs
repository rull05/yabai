import { performance } from 'node:perf_hooks'
import assert from 'node:assert/strict'
import { Command, Yabai } from '../dist/index.js'
const logger = { level:'silent', child(){return this}, trace(){}, debug(){}, info(){}, warn(){}, error(){} }
const bot = { id:'9@lid', phone:'900@s.whatsapp.net' }, sender = { id:'1@lid', phone:'100@s.whatsapp.net' }
const rounds = 5, iterations = 5000
const median = a => [...a].sort((a,b)=>a-b)[Math.floor(a.length/2)]
console.log(`Node ${process.version}; median microseconds per synthetic message, ${rounds} x ${iterations}; no network; compiled Prism; native codec installed in both paths`)
for (const [name, chatId, text] of [['private hit',sender.id,'!ping'],['group hit','123@g.us','!ping'],['group miss','123@g.us','hello']]) {
    let ingress, sends = 0, legacySends = 0
    const portable = new Yabai({transport:{name:'bench',identity:bot,async start(i){ingress=i},async stop(){},async sendText(){return{id:`p${++sends}`}}}})
    const native = new Yabai({auth:{state:{creds:{},keys:{}}},baileys:()=>({connection:null,async connect(){},async disconnect(){}})})
    for (const app of [portable,native]) app.useLogger(logger).usePrefix('!').compile().prism().register(new Command().name('ping').action('pong'))
    const conn = { user:{id:bot.phone,lid:bot.id},logger,async sendMessage(jid,content){return{key:{remoteJid:jid,id:`n${++legacySends}`,fromMe:true,...(jid.endsWith('@g.us')?{participant:bot.id,participantAlt:bot.phone}:{})},message:{conversation:content.text}}} }
    await portable.run()
    let i=0
    const nativeRun = () => native.handle({key:{remoteJid:chatId,id:`in${++i}`,...(chatId.endsWith('@g.us')?{participant:sender.id,participantAlt:sender.phone}:{remoteJidAlt:sender.phone})},message:{conversation:text}},conn)
    const portableRun = () => ingress.receive({id:`in${++i}`,chatId,sender,text})
    const timings = {native:[],portable:[]}
    for(let j=0;j<1000;j++){await nativeRun();await portableRun()}
    for(let r=0;r<rounds;r++) for(const key of r%2?['portable','native']:['native','portable']){
        const run=key==='native'?nativeRun:portableRun, start=performance.now()
        for(let j=0;j<iterations;j++)await run()
        timings[key].push((performance.now()-start)*1000/iterations)
    }
    assert.equal(sends,legacySends); assert.equal(sends,text==='!ping'?rounds*iterations+1000:0)
    const nativeUs=median(timings.native), portableUs=median(timings.portable)
    console.log(JSON.stringify({name,nativeUs,portableUs,overheadPercent:(portableUs/nativeUs-1)*100,sends}))
    await portable.stop()
}
