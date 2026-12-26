import { Yabai, type TransportAdapter, type TransportIngress, t } from '../../packages/yabai/src/index.js'
const adapter: TransportAdapter = {
    name: 'typed', identity: { id: '9@lid' },
    async start(ingress: TransportIngress) {
        void ingress.receive({ id: '1', chatId: '1@lid', sender: { id: '1@lid' }, text: 'ping' })
        // @ts-expect-error message ID required
        void ingress.receive({ chatId: '1@lid', sender: { id: '1@lid' }, text: 'ping' })
    },
    async stop() {},
    async sendText(message) { const text: string = message.text; return { id: text } },
}
new Yabai({ transport: adapter }).state('counter', 0).command('ping', c => c.arguments({ number: t.int().required() }).action(({ args, store }) => String(args.number + store.counter)))
// @ts-expect-error adapter configuration and native auth are mutually exclusive
new Yabai({ transport: adapter, auth: {} })
// @ts-expect-error invalid participant role
const invalid: import('../../packages/yabai/src/transport/contract.js').TransportParticipant = { id: '1@lid', role: 'owner' }
void invalid

import type { TransportMediaSend, TransportMutation } from '../../packages/yabai/src/transport/contract.js'
const media: TransportMediaSend = { chatId: '1@lid', kind: 'image', source: Buffer.from('test') }
const mutation: TransportMutation = { chatId: '1@lid', messageId: 'm', fromMe: true, kind: 'edit', text: 'updated' }
// @ts-expect-error A pin requires a supported expiry.
const invalidPin: TransportMutation = { chatId: '1@lid', messageId: 'm', fromMe: true, kind: 'pin' }
void [media, mutation, invalidPin]
new Yabai({}).command('ping', c => c.action('pong'))
new Yabai().command('ping', c => c.action('pong'))
// @ts-expect-error old native credentials are not a valid initializer
new Yabai({ auth: {} })
