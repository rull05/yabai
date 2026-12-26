import { Yabai, YabaiPlugin, t, stop, type TransportAdapter, type PluginContext } from '../../packages/yabai/src/index.js'

declare const transport: TransportAdapter
const db = { find: (id: string) => ({ id, name: 'Ada' }) }
export const database = new YabaiPlugin({ name: 'database' })
    .decorate('db', db)
    .state('queries', 0)
    .onStart(({ db, store }) => { const name: string = db.find('1').name; store.queries++ })
    .onStop(({ store }) => { store.queries = 0 })
export const security = new YabaiPlugin({ name: 'security' })
    .use(database)
    .extend(seed => seed.resolve(({ sender, db }) => {
        const address = sender.lid ?? sender.jid
        if (!address) throw new Error('Missing sender identity')
        return { user: db.find(address) }
    }))
    .extend(seed => seed.macro({ quota: (duration: number) => ({ cooldown: { duration, scope: 'sender' as const } }) }))
    .command('profile', seed => seed.action(({ user, store }) => { store.queries++; return user.name }))

// Promise, lazy factory, module default and direct source all preserve declared types.
const lazy = () => Promise.resolve({ default: security })
export const app = new Yabai({ transport })
    .use(Promise.resolve({ default: database }))
    .use(lazy)
    .use({ default: security })
    .state('requests', 0)
    .decorate('version', '1.8.0')
    .extend(seed => seed.options({ limit: t.int().default(10) }))
    .onApplicationStart(({ db, version, store }) => { const label: string = version; db.find('1'); store.requests++ })
    .command('search', seed => seed.configure({ quota: 500 }).action(({ db, user, version, options, store }) => {
        const limit: number = options.limit
        const label: string = version
        const name: string = user.name
        store.requests++
        store.queries++
        db.find(user.id)
        // @ts-expect-error mutable state must retain its type
        store.requests = 'bad'
        // @ts-expect-error no such context field
        user.missing
        return name
    }))
    .group('admin', seed => seed.scope('group').configure({ quota: 500 })
        .mount(child => child.name('info').action(({ user, store, kind }) => {
            const group: 'group' = kind
            store.requests++
            return user.name
        })))
app.store.requests++
app.applicationContext.db.find('1')
// @ts-expect-error application lifecycle does not have dynamic per-message resolved values
app.onApplicationStart(ctx => { ctx.user })
// @ts-expect-error duplicate field
app.decorate('version', 2)
// @ts-expect-error duplicate state
app.state('requests', '')
// @ts-expect-error reserved field
new YabaiPlugin({ name: 'bad' }).decorate('sender', {})
// @ts-expect-error application-wide extensions must keep message scope all
new YabaiPlugin({ name: 'bad' }).extend(seed => seed.scope('group'))
// @ts-expect-error application-wide extensions cannot choose local visibility
new Yabai({ transport }).extend(seed => seed.as('local'))
// @ts-expect-error unknown macro
app.command('bad', seed => seed.configure({ missing: true }).action('ok'))
// @ts-expect-error wrong macro input
app.command('bad', seed => seed.configure({ quota: 'bad' }).action('ok'))
// @ts-expect-error plugin does not expose fields of a later plugin
new YabaiPlugin({ name: 'bad' }).command('bad', seed => seed.action(ctx => ctx.db))
const context: PluginContext<typeof app['~Singleton']> = app.applicationContext
const n: number = context.store.requests

// Named public types should remain portable when exporting applications and plugins.
export const guarded = new YabaiPlugin({ name: 'guarded' }).extend(seed => seed.guard(({ sender }) => !!(sender.lid ?? sender.jid) || stop()))
export const dynamicPlugin = new YabaiPlugin({ name: 'lazy' }).use(() => import('./plugin-fixture.js'))
export const dynamicApp = new Yabai({ transport }).use(() => import('./plugin-fixture.js'))
    .command('test', seed => seed.action(({ label }) => { const s: string = label; return s }))

app.group('nested', group => group
    .macro({ local: () => ({ decorator: { localValue: 1 } }) })
    .mount(child => child.name('middle').mount(leaf => leaf.name('leaf')
        .configure({ quota: 500 }).action(({ user }) => user.name))))
app.group('sibling', group => group.mount(child => child.name('one').configure({ quota: 100 }).action('ok'))
    .mount(child => child.name('two').configure({ quota: 100 }).action('ok')))
new Yabai({ transport }).group('test', group => group.macro({ local: () => ({}) }).mount(child => child.name('bad')
    // @ts-expect-error group-local macro definitions remain local
    .configure({ local: true }).action('no')))

// @ts-expect-error incompatible same-name state contributions
new Yabai({ transport }).use(new YabaiPlugin({ name: 'n' }).state('x', 0)).use(new YabaiPlugin({ name: 's' }).state('x', ''))
// @ts-expect-error cross-stage context collision
new YabaiPlugin({ name: 'a' }).decorate('value', 1).use(new YabaiPlugin({ name: 'b' }).extend(seed => seed.resolve(() => ({ value: 1 }))))
