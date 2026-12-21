// Real consumer-install gate: requires registry access and a built package.
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
const dir = await mkdtemp(join(tmpdir(), 'yabai-transport-smoke-'))
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm'
const run = (exe, args, cwd = process.cwd()) => execFileSync(exe, args, { cwd, encoding: 'utf8', stdio: ['ignore','pipe','inherit'], timeout: 180000 })
try {
    const packed = JSON.parse(run(npm,['pack','--ignore-scripts','--json','--pack-destination',dir]))[0]
    await writeFile(join(dir,'package.json'), JSON.stringify({name:'portable-smoke',private:true,type:'module',dependencies:{yabai:'file:'+join(dir,packed.filename)}}))
    run(npm,['install','--ignore-scripts','--omit=dev','--omit=optional','--no-audit','--no-fund'],dir)
    await writeFile(join(dir,'smoke.mjs'), `import assert from 'node:assert/strict'; import {createRequire} from 'node:module'; const req=createRequire(import.meta.url); assert.throws(()=>req.resolve('baileys'),{code:'MODULE_NOT_FOUND'}); const {Yabai,Command}=await import('yabai/core'); const {TransportUnsupportedError}=await import('yabai/transport'); let ingress,output; const app=new Yabai({transport:{name:'smoke',identity:{id:'9@lid'},async start(i){ingress=i},async stop(){},async sendText(m){output=m.text;return{id:'out'}}}}).prism().compile().usePrefix('!').register(new Command().name('ping').action('pong')); await app.run(); await ingress.receive({id:'in',chatId:'1@lid',sender:{id:'1@lid'},text:'!ping'}); assert.equal(output,'pong'); assert.throws(()=>app.authState,TransportUnsupportedError); await app.stop(); console.log('Portable package ran without Baileys');`)
    console.log(run(process.execPath,['smoke.mjs'],dir).trim())
} finally { await rm(dir,{recursive:true,force:true}) }
