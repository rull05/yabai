import { Yabai, YabaiPlugin, t, type TransportAdapter } from '../../packages/yabai/src/index.js'

declare const transport: TransportAdapter
export const ping = new Yabai().decorate('label', 'Pong!').state('count', 0)
    .model({ input: t.int().required() })
    .extend(seed => seed.macro({ tagged: (tag: string) => ({ decorator: { tag } }) }))
    .command('ping', c => c.action(({ label, store }) => { store.count++; return label }))
export const nested = new Yabai().use(() => Promise.resolve({ default: ping }))
export const mixed = new YabaiPlugin({ name: 'mixed' }).use(nested)
export const app = new Yabai({ transport })
    .withOptions({ prefix: '!' })
    .extend(seed => seed.guard(({ sender }) => sender.jid === '628123@s.whatsapp.net'))
    .use(mixed)
    .command('root', c => c.arguments({ number: 'input' }).configure({ tagged: 'tag' }).action(({ label, store, args, tag }) => {
        const text: string = label
        const count: number = store.count + args.number
        const selected: string = tag
        // @ts-expect-error state types cannot be changed by composition
        store.count = 'bad'
        // @ts-expect-error unknown decorator
        const missing = store.missing
        return `${text}:${count}:${selected}`
    }))
// @ts-expect-error incompatible contributions must still be rejected
new Yabai({ transport }).use(ping).use(new Yabai().state('count', 'bad'))

// @ts-expect-error transport owners cannot declare a plugin name
new Yabai({ transport, name: 'not-a-plugin' })
