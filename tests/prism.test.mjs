import { fixtureTransport } from './helpers/transport.mjs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Command, Yabai, YabaiPlugin, t, stop, ContextUnavailableError, GroupChat, GroupSender } from '../dist/index.js'

const jid = '12345@g.us', user = '123@lid', bot = '456@lid'
const raw = (text, group = true) => ({ key: { remoteJid: group ? jid : '123@s.whatsapp.net', id: 'message', ...(group ? { participant: user } : {}) }, message: { conversation: text }, pushName: 'Alice' })
function fixture(mode = 'prism', execution = 'dynamic', admin = true) {
    const replies = [], errors = [], warnings = []
    let fetches = 0, failure = false
    const logger = { info() {}, warn(...args) { warnings.push(args) }, error(...args) { errors.push(args) }, trace() {}, debug() {}, child() { return this } }
    const app = new Yabai({ transport: fixtureTransport({ async connect() {}, async disconnect() {} }) }).usePrefix('!').useLogger(logger).useContextMode(mode).useExecutionMode(execution)
    const conn = { logger, user: { id: '456@s.whatsapp.net', lid: bot }, async groupMetadata(id) {
        fetches++
        if (failure) throw Error('metadata unavailable')
        return { id, subject: 'Test group', participants: [{ id: user, lid: user, phoneNumber: '123@s.whatsapp.net', admin: admin ? 'admin' : null }, { id: bot, lid: bot, phoneNumber: '456@s.whatsapp.net', admin: 'admin' }] }
    }, async sendMessage(id, content) {
        replies.push(content.text)
        return { key: { remoteJid: id, id: 'reply', fromMe: true, participant: bot }, message: { conversation: content.text } }
    } }
    return { app, conn, replies, errors, warnings, get fetches() { return fetches }, fail() { failure = true }, dispatch(text, group = true) { return app.handle(raw(text, group), conn) } }
}

test('Prism avoids metadata and message construction for unmatched group messages and constant replies', async () => {
    const f = fixture()
    f.app.register(new Command().name('ping').action('pong'))
    f.app.register(new Command().name('literal').action(() => 'literal'))
    await f.dispatch('unmatched'); await f.dispatch('!ping'); await f.dispatch('!literal')
    assert.equal(f.fetches, 0)
    assert.deepEqual(f.replies, ['pong', 'literal'])
    assert.equal(f.errors.length, 0)
})

test('eager mode remains the default and can be restored', async () => {
    const f = fixture('eager')
    assert.equal(new Yabai({ transport: fixtureTransport() }).contextMode, 'eager')
    f.app.register(new Command().name('ping').action('pong'))
    await f.dispatch('unmatched'); assert.equal(f.fetches, 1)
    f.app.prism(); f.app.caches.groups.delete(jid)
    await f.dispatch('!ping'); assert.equal(f.fetches, 1)
    f.app.useContextMode('eager'); await f.dispatch('!ping'); assert.equal(f.fetches, 2)
    assert.deepEqual(f.replies, ['pong', 'pong'])
    assert.throws(() => f.app.useContextMode('bad'), TypeError)
})

test('unknown, bound, and spoofed callback source are conservative; explicit requirements are additive', async () => {
    const f = fixture()
    const handler = ({ chat }) => chat.subject
    handler.toString = () => "() => 'fake'"
    const cmd = new Command().name('info').action(handler)
    assert.equal(cmd.getContextRequirements().reason, 'unknown')
    assert.equal(new Command().action((() => 'bound').bind(null)).getContextRequirements().requirement, 'groupMetadata')
    assert.equal(new Command().action('x').requires('groupMetadata').requires('basic').getContextRequirements().requirement, 'groupMetadata')
    assert.throws(() => cmd.requires('invalid'), TypeError)
    f.app.register(cmd); await f.dispatch('!info')
    assert.equal(f.fetches, 1); assert.deepEqual(f.replies, ['Test group'])
})

test('message listeners force eager context and may mutate text before routing', async () => {
    const f = fixture()
    f.app.register(new Command().name('ping').action('pong'))
    f.app.onMessage(msg => { assert.ok(msg.chat instanceof GroupChat); assert.ok(msg.sender instanceof GroupSender); msg.text = '!ping' })
    await f.dispatch('unmatched'); assert.equal(f.fetches, 1); assert.deepEqual(f.replies, ['pong'])
})

test('hears hooks receive complete context even without matching command name', async () => {
    const f = fixture(); let heard = false
    f.app.register(new Command().name('hear').on('hears', msg => { heard = msg.sender.isAdmin(); return true }).action('never'))
    await f.dispatch('unmatched'); assert.equal(f.fetches, 1); assert.equal(heard, true); assert.deepEqual(f.replies, [])
})

test('guards, schemas, wrappers, finalizers and quotas cannot be downgraded by basic declarations', async () => {
    for (const execution of ['dynamic', 'compiled']) {
        const f = fixture('prism', execution, false)
        const cmd = new Command().name('admin').requires('basic').guard(ctx => ctx.sender.isAdmin() || stop('denied')).action('secret')
        f.app.register(cmd); await f.dispatch('!admin'); assert.equal(f.fetches, 1); assert.deepEqual(f.replies, ['denied'])
        for (const extension of [new Command().arguments({ target: t.user().required() }), new Command().wrap(async (_, next) => next()), new Command().onFinally(() => {}), new Command().cooldown({ duration: 1000, scope: 'sender' }), new Command().derive(() => ({ value: 1 }))]) {
            assert.equal(new Command().requires('basic').use(extension).action('x').getContextRequirements().requirement, 'groupMetadata')
        }
    }
})

test('parent requirements, guard changes and direct handler replacement are observed in compiled mode', async () => {
    const f = fixture('prism', 'compiled', false)
    const child = new Command().name('leaf').action('initial')
    const root = new Command().name('root').mount(child)
    f.app.register(root); await f.dispatch('!root leaf'); assert.equal(f.fetches, 0)
    child.handler[0] = ({ sender }) => sender.id
    await f.dispatch('!root leaf'); assert.equal(f.fetches, 1); assert.equal(f.replies.at(-1), user)
    f.app.caches.groups.delete(jid); root.guard(ctx => ctx.sender.isAdmin() || stop('denied'))
    await f.dispatch('!root leaf'); assert.equal(f.fetches, 2); assert.equal(f.replies.at(-1), 'denied')
    const parent = new Command().requires('groupMetadata').mount(seed => seed.name('child').action('x'))
    assert.equal(parent.getSubcommands().child.getContextRequirements().reason, 'inherited')
})

test('one group hydration is shared across candidate clones and concurrent messages', async () => {
    const f = fixture(); const contexts = []
    f.app.register(new Command().name('first').alias('both').action(ctx => { contexts.push(ctx.chat); return ctx.sender.id }))
    f.app.register(new Command().name('second').alias('both').action(ctx => { contexts.push(ctx.chat); return ctx.chat.subject }))
    await f.dispatch('!both'); assert.equal(f.fetches, 1); assert.equal(contexts.length, 2); assert.equal(contexts[0], contexts[1])
    f.app.caches.groups.delete(jid)
    await Promise.all([f.dispatch('!both'), f.dispatch('!both')]); assert.equal(f.fetches, 2)
})

test('basic context supports safe message fields and literal replies; unavailable fields fail closed', async () => {
    const f = fixture(); let thrown
    f.app.register(new Command().name('echo').requires('basic').action(async ctx => {
        assert.equal(ctx.kind, 'group'); assert.equal(ctx.isGroup(), true); assert.equal(ctx.clone().text, '!echo hi')
        try { void ctx.sender } catch (err) { thrown = err }
        const sent = await ctx.reply(ctx.query); assert.equal(sent.text, 'hi'); assert.equal(sent.isGroup(), true)
    }))
    await f.dispatch('!echo hi'); assert.equal(f.fetches, 0); assert.deepEqual(f.replies, ['hi']); assert.ok(thrown instanceof ContextUnavailableError)
})

test('basic redirects hydrate a protected target before execution; private messages are unchanged', async () => {
    for (const execution of ['dynamic', 'compiled']) {
        const f = fixture('prism', execution, false)
        const target = new Command().name('target').guard(({ sender }) => sender.isAdmin() || stop('denied')).action('secret')
        f.app.register(new Command().name('from').requires('basic').action(async ctx => { await ctx.redirect(target) }))
        await f.dispatch('!from'); assert.equal(f.fetches, 1); assert.deepEqual(f.replies, ['denied'])
        f.app.register(new Command().name('private').action(ctx => ctx.sender.id))
        await f.dispatch('!private', false); assert.equal(f.fetches, 1); assert.equal(f.replies.at(-1), '123@s.whatsapp.net')
    }
})

test('metadata failure cannot authorize a protected command; a constant candidate can still reply', async () => {
    const f = fixture(); f.fail()
    f.app.register(new Command().name('basic').alias('both').action('pong'))
    f.app.register(new Command().name('protected').alias('both').guard(() => true).action('secret'))
    await f.dispatch('!both'); assert.equal(f.fetches, 1); assert.deepEqual(f.replies, ['pong']); assert.equal(f.errors.length, 1)
    await f.dispatch('!both'); assert.equal(f.fetches, 1); assert.deepEqual(f.replies, ['pong', 'pong']); assert.equal(f.errors.length, 2)
})

test('application plugins and macro requirements participate in Prism planning', async () => {
    const f = fixture('prism', 'compiled')
    const plugin = new YabaiPlugin({ name: 'requirements' }).extend(seed => seed.macro({ full: () => ({ requires: 'groupMetadata' }) }))
    f.app.use(plugin).command('ping', seed => seed.action('pong')).command('full', seed => seed.configure({ full: true }).action('full'))
    await f.app.run(); await f.dispatch('!ping'); assert.equal(f.fetches, 0)
    await f.dispatch('!full'); assert.equal(f.fetches, 1); assert.deepEqual(f.replies, ['pong', 'full']); await f.app.stop()
})

test('transactional macro requirements are not installed after a failed expansion', () => {
    const cmd = new Command().macro({ full: () => ({ requires: 'groupMetadata' }) }).action('ok')
    assert.throws(() => cmd.configure({ full: true, invalid: true }))
    assert.equal(cmd.getContextRequirements().requirement, 'basic')
    cmd.configure({ full: true }); assert.equal(cmd.getContextRequirements().requirement, 'groupMetadata')
})

test('context-aware user schemas hydrate real mentions and quoted senders in both engines', async () => {
    for (const execution of ['dynamic', 'compiled']) {
        const f = fixture('prism', execution)
        f.app.register(new Command().name('target').arguments({ target: t.user().fromContext().required() }).action(({ args }) => args.target.id))
        const mentioned = raw('!target')
        mentioned.message = { extendedTextMessage: { text: '!target', contextInfo: { mentionedJid: [user] } } }
        await f.app.handle(mentioned, f.conn)
        const quoted = raw('!target')
        quoted.message = { extendedTextMessage: { text: '!target', contextInfo: { participant: user, stanzaId: 'quoted', quotedMessage: { conversation: 'hello' } } } }
        await f.app.handle(quoted, f.conn)
        assert.equal(f.fetches, 1); assert.deepEqual(f.replies, [user, user]); assert.equal(f.errors.length, 0)
    }
})

test('scope mismatch, unrecognized nested command and regex nonmatches do not hydrate', async () => {
    const f = fixture()
    f.app.register(new Command().name('private').scope('private').action('x'))
    f.app.register(new Command().name('root').mount(child => child.name('leaf').action('x')))
    const regex = new Command().name('regex').action('x'); regex.meta.pattern = /^match\d+$/; f.app.register(regex)
    await f.dispatch('!private'); await f.dispatch('!root unknown'); await f.dispatch('unmatched')
    assert.equal(f.fetches, 0); assert.deepEqual(f.replies, [])
})

test('custom command dispatch implementations receive eager context', async () => {
    const f = fixture()
    class Custom extends Command {
        async handle(app, msg, conn, prefix) {
            assert.ok(msg.sender instanceof GroupSender)
            return super.handle(app, msg, conn, prefix)
        }
    }
    f.app.register(new Custom().name('custom').action('ok'))
    await f.dispatch('!custom'); assert.equal(f.fetches, 1); assert.deepEqual(f.replies, ['ok'])
})
