// Real consumer-install gate: requires registry access and a built package.
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
const dir = await mkdtemp(join(tmpdir(), 'yabai-transport-smoke-'))
const rootPackage = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
const tsc = process.platform === 'win32' ? 'tsc.cmd' : 'tsc'
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm'
const run = (exe, args, cwd = process.cwd()) => execFileSync(exe, args, { cwd, encoding: 'utf8', stdio: ['ignore','pipe','inherit'], timeout: 180000 })
try {
    const packed = JSON.parse(run(npm,['pack','./packages/yabai','--ignore-scripts','--json','--pack-destination',dir]))[0]
    await writeFile(join(dir,'package.json'), JSON.stringify({name:'portable-smoke',private:true,type:'module',dependencies:{yabai:'file:'+join(dir,packed.filename),'@types/node':rootPackage.devDependencies['@types/node']}}))
    run(npm,['install','--ignore-scripts','--omit=dev','--omit=optional','--no-audit','--no-fund'],dir)
    await writeFile(join(dir,'smoke.mjs'), `import assert from 'node:assert/strict'; import {createRequire} from 'node:module'; const req=createRequire(import.meta.url); for(const name of ['baileys','zapo-js','@yabaijs/baileys-adapter','@yabaijs/zapo-adapter']) assert.throws(()=>req.resolve(name),{code:'MODULE_NOT_FOUND'}); assert.throws(()=>req.resolve('fluent-ffmpeg'),{code:'MODULE_NOT_FOUND'}); const {Yabai,Command}=await import('yabai'); const {TransportUnsupportedError}=await import('yabai/transport'); let ingress,output,media; const app=new Yabai({transport:{name:'smoke',identity:{id:'9@lid'},async start(i){ingress=i},async stop(){},async sendText(m){output=m.text;return{id:'out'}},async sendMedia(m){media=m.kind;return{id:'image'}}}}).prism().compile().usePrefix('!').register(new Command().name('ping').action('pong')).register(new Command().name('media').action(async ctx=>{await ctx.reply({image:Buffer.from('data')})})); await app.run(); await ingress.receive({id:'in',chatId:'1@lid',sender:{id:'1@lid'},text:'!ping'}); assert.equal(output,'pong'); await ingress.receive({id:'in2',chatId:'1@lid',sender:{id:'1@lid'},text:'!media'}); assert.equal(media,'image'); assert.equal('authState' in app,false); await app.stop(); console.log('Portable text and media ran without Baileys or fluent-ffmpeg');`)
    console.log(run(process.execPath,['smoke.mjs'],dir).trim())
    await writeFile(join(dir, 'smoke.ts'), `import { Yabai, t, type TransportAdapter, type RuntimeConnection, type MessageEnvelope } from 'yabai';
const adapter: TransportAdapter = {name:'typed',identity:{id:'9@lid'},async start(){},async stop(){},async sendText(message){return{id:message.text}}};
export const app = new Yabai({transport:adapter}).state('count',1).command('ping',c=>c.arguments({count:t.int().required()}).action(({args,store,conn,webMessage})=>{const number:number=args.count+store.count;const connection:RuntimeConnection=conn;const envelope:MessageEnvelope=webMessage;
// @ts-expect-error Native methods must not leak into core.
connection.ev.on('messages.upsert',()=>{});
return String(number)+envelope.key.id;}));`)
    await writeFile(join(dir, 'tsconfig.json'), JSON.stringify({compilerOptions:{module:'NodeNext',moduleResolution:'NodeNext',target:'ES2022',lib:['ESNext'],types:['node'],strict:true,skipLibCheck:false,declaration:true,emitDeclarationOnly:true,outDir:'types'},include:['smoke.ts']}))
    run(tsc, ['-p','tsconfig.json'], dir)
    console.log('Portable package type-check and declaration emit passed without Baileys')
} finally { await rm(dir,{recursive:true,force:true}) }
