import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as legacy from 'yabai'
import * as portable from 'yabai/core'

test('legacy and portable entries share declarations without changing normalized transport behavior', async () => {
    assert.equal(legacy.Command, portable.Command); assert.equal(legacy.Yabai, portable.Yabai)
    let ingress, output
    const app = new portable.Yabai({ transport: {
        name: 'test', identity: { id: '9@lid' },
        async start(value) { ingress = value }, async stop() {},
        async sendText(value) { output = value; return { id: 'out' } },
    } }).prism().usePrefix('!').register(new legacy.Command().name('ping').action('pong'))
    await app.run(); await ingress.receive({ id: 'in', chatId: '123@g.us', sender: { id: '1@lid' }, text: '!ping' })
    assert.equal(output.text, 'pong'); await app.stop()
})

test('native socket access is explicit and cannot cast a normalized facade', async () => {
    const { getBaileysSocket } = await import('yabai/baileys')
    const app = new portable.Yabai({ transport: { name:'test', identity:{id:'9@lid'}, async start(){}, async stop(){}, async sendText(){return{id:'1'}} } })
    assert.throws(() => getBaileysSocket(app), /normalized transport/)
    const native = new legacy.Yabai({auth:{}})
    assert.equal(getBaileysSocket(native), null)
    const custom = new legacy.Yabai({auth:{},baileys:()=>({connection:{},async connect(){},async disconnect(){}})})
    assert.throws(() => getBaileysSocket(custom), /not created by the Baileys adapter/)
})
