import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Yabai, Command } from 'yabai'

test('portable connection uses the Yabai lifecycle surface without legacy aliases', async () => {
    let ingress, received
    const app = new Yabai({ transport: { name: 'core', identity: { id: '9@lid' }, async start(value) { ingress = value }, async stop() {}, async sendText(m) { return { id: 'reply' } } } })
        .prism().usePrefix('!').register(new Command().name('ping').requires('basic').action(({ conn, webMessage }) => { received = { conn, webMessage }; return 'pong' }))
    assert.equal('baileys' in app, false)
    assert.equal(app.connection.connection, null)
    await app.run()
    try {
        await ingress.receive({ id: 'incoming', chatId: '1@lid', sender: { id: '1@lid' }, text: '!ping' })
        assert.equal(received.conn, app.connection.connection)
        assert.equal(received.webMessage.key.id, 'incoming')
        assert.equal(received.webMessage.message.conversation, '!ping')
        assert.equal(received.conn.ev, undefined)
    } finally { await app.stop() }
    assert.equal(app.connection.connection, null)
})

test('allows transport-free plugins and rejects native constructor options', async () => {
    for (const value of [null, [], { auth: {} }, { transport: {} }, { transport: null }]) {
        assert.throws(() => new Yabai(value), TypeError)
    }
    for (const plugin of [new Yabai(), new Yabai({})]) {
        assert.equal(plugin.hasTransport, false)
        await assert.rejects(plugin.run(), /configure a transport/)
    }
    const transport = { name:'test', identity:{id:'9@lid'}, async start(){}, async stop(){}, async sendText(){return{id:'out'}} }
    assert.throws(() => new Yabai({ transport, auth: {} }), TypeError)
})

test('same application can run with two isolated adapters, then stop either one', async () => {
    function adapter(name, id) {
        let ingress
        const out = []
        return { out, get ingress(){return ingress}, transport: { name, identity:{id}, async start(value){ingress=value}, async stop(){}, async sendText(value){out.push(value);return{id:`${name}-${out.length}`}} } }
    }
    function createApp(transport) { return new Yabai({ transport }).usePrefix('!').prism().compile().command('ping', c => c.action('pong')) }
    const a=adapter('first','9@lid'), b=adapter('second','8@lid'), first=createApp(a.transport), second=createApp(b.transport)
    const input={id:'in',chatId:'1@lid',sender:{id:'1@lid'},text:'!ping'}
    await Promise.all([first.run(),second.run()])
    try {
        await Promise.all([a.ingress.receive(input),b.ingress.receive(input)])
        assert.equal(a.out[0].text,'pong'); assert.equal(b.out[0].text,'pong')
        await first.stop()
        await a.ingress.receive({...input,id:'in2'})
        await b.ingress.receive({...input,id:'in2'})
        assert.equal(a.out.length,1); assert.equal(b.out.length,2)
    } finally { await Promise.all([first.stop(),second.stop()]) }
})
