import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Yabai, Command } from 'yabai/core'

test('portable connection uses the Yabai lifecycle surface and preserves the legacy alias', async () => {
    let ingress, received
    const app = new Yabai({ transport: { name: 'core', identity: { id: '9@lid' }, async start(value) { ingress = value }, async stop() {}, async sendText(m) { return { id: 'reply' } } } })
        .prism().usePrefix('!').register(new Command().name('ping').requires('basic').action(({ conn, webMessage }) => { received = { conn, webMessage }; return 'pong' }))
    assert.equal(app.connection, app.baileys)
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
