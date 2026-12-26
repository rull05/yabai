import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Yabai, YabaiPlugin, PluginError } from '../dist/index.js'
import { MemoryAdapter } from '../packages/adapter-memory/dist/index.js'

const code = expected => error => error instanceof PluginError && error.code === expected
const memory = () => new MemoryAdapter({ identity: { id: '9@lid' } })
const root = transport => new Yabai({ transport }).withOptions({ prefix: '!' })
const incoming = (text, id, phone = '628123@s.whatsapp.net') => ({
    id, chatId: '1@lid', sender: { id: '1@lid', phone }, text,
})

for (const compiled of [false, true]) {
    test(`transport-free command inherits root prefix and owner guard (${compiled ? 'compiled/prism' : 'dynamic/eager'})`, async () => {
        const ping = new Yabai().command('ping', c => c.action('Pong!'))
        const adapter = memory()
        const config = { OWNER_JID: '628123@s.whatsapp.net' }
        const app = root(adapter).extend(seed => seed.guard(({ sender }) => sender.pn === config.OWNER_JID)).use(ping)
        if (compiled) app.compile().prism()
        assert.equal(ping.hasTransport, false)
        assert.equal(ping.transportInfo, undefined)
        assert.equal(app.hasTransport, true)
        await app.run()
        try {
            await adapter.receive(incoming('!ping', 'allowed'))
            await adapter.receive(incoming('!ping', 'denied', '628999@s.whatsapp.net'))
            await adapter.receive(incoming('ping', 'wrong-prefix'))
            assert.deepEqual(adapter.drainOutbox().map(x => x.text), ['Pong!'])
            assert.equal(ping.commands.size, 0)
            assert.equal(app.commands.size, 1)
        } finally { await app.stop() }
    })
}

test('nested Yabai plugins merge typed context, deduplicate and keep each root independent', async () => {
    const events = []
    const shared = new Yabai({ name: 'shared' }).decorate('label', 'pong').state('count', 0)
        .onApplicationStart(({ store }) => { events.push('start'); store.count++ })
        .onApplicationStop(() => { events.push('stop') })
    const ping = new Yabai().use(shared).command('ping', c => c.action(({ label, store }) => `${label}:${++store.count}`))
    const nested = new YabaiPlugin({ name: 'nested' }).use(() => Promise.resolve({ default: shared })).use(ping)
    const adapterA = memory(), adapterB = memory()
    const create = transport => root(transport).use(nested).use(ping).use(shared)
        .command('root', c => c.action(({ label, store }) => `${label}:${++store.count}`))
    const a = create(adapterA), b = create(adapterB)
    await Promise.all([a.run(), b.run()])
    try {
        assert.equal(a.pluginNames.length, 3)
        assert.deepEqual(a.pluginNames, b.pluginNames)
        assert.deepEqual(events, ['start', 'start'])
        assert.notEqual(a.store, b.store)
        assert.notEqual(a.commands.get('ping').cmd, b.commands.get('ping').cmd)
        await adapterA.receive(incoming('!ping', 'a'))
        await adapterA.receive(incoming('!root', 'a2'))
        await adapterB.receive(incoming('!ping', 'b'))
        assert.deepEqual(adapterA.drainOutbox().map(x => x.text), ['pong:2', 'pong:3'])
        assert.deepEqual(adapterB.drainOutbox().map(x => x.text), ['pong:2'])
        assert.equal(a.store.count, 3); assert.equal(b.store.count, 2)
        assert.throws(() => ping.command('late', c => c.action('no')), code('PLUGIN_STATE'))
        await a.stop()
        await adapterB.receive(incoming('!root', 'b2'))
        assert.equal(adapterB.drainOutbox()[0].text, 'pong:3')
    } finally { await Promise.all([a.stop(), b.stop()]) }
    assert.deepEqual(events, ['start', 'start', 'stop', 'stop'])
})

test('plugins are inspectable but cannot connect or own root settings', async () => {
    let starts = 0
    const ping = new Yabai().command('ping', c => c.action('pong')).onApplicationStart(() => { starts++ })
    await assert.rejects(ping.run(), code('PLUGIN_STATE'))
    await assert.rejects(ping.stop(), code('PLUGIN_STATE'))
    assert.throws(() => ping.connection, code('PLUGIN_STATE'))
    assert.throws(() => ping.usePrefix('!'), code('PLUGIN_STATE'))
    assert.throws(() => ping.on('message', () => {}), code('PLUGIN_STATE'))
    const manifest = await ping.getManifest()
    assert.equal('transport' in manifest, false)
    assert.equal(manifest.commands[0].name, 'ping')
    assert.equal(starts, 0)
    const adapter = memory(), app = root(adapter).use(ping)
    await app.run()
    try {
        await adapter.receive(incoming('!ping', 'in'))
        assert.equal(adapter.drainOutbox()[0].text, 'pong')
        assert.equal(starts, 1)
    } finally { await app.stop() }
})

test('reject root instances, cycles and conflicting plugin names before connecting', async () => {
    const connected = root(memory())
    const a = new Yabai(), b = new Yabai().use(a)
    a.use(b)
    for (const [source, expected] of [
        [connected, 'INVALID_PLUGIN'],
        [() => Promise.resolve({ default: connected }), 'INVALID_PLUGIN'],
        [a, 'PLUGIN_CYCLE'],
        [new Yabai().use(new Yabai({ name: 'duplicate' })).use(new YabaiPlugin({ name: 'duplicate' })), 'PLUGIN_CONFLICT'],
    ]) {
        const adapter = memory(), app = root(adapter).use(source)
        await assert.rejects(app.run(), code(expected))
        assert.equal(app.commands.size, 0)
        assert.equal(app.connection.connection, null)
        await assert.rejects(adapter.receive(incoming('!ping', 'in')), /not connected/)
    }
})
