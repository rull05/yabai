import { Yabai, Command, t, type RuntimeConnection, type MessageEnvelope, type MessageBody, type MessageContent, type GroupMetadata, type TransportAdapter } from '../../packages/yabai/src/index.js'

const adapter: TransportAdapter = {
    name: 'type-test', identity: { id: '9@lid' },
    async start(ingress) { void ingress },
    async stop() {},
    async sendText(message) { return { id: message.text } },
}
export const portable = new Yabai({ transport: adapter }).state('count', 1).command('ping', c => c
    .arguments({ count: t.int().required() })
    .action(async ({ args, store, conn, webMessage, reply }) => {
        const input: number = args.count + store.count
        const connection: RuntimeConnection = conn
        const envelope: MessageEnvelope = webMessage
        const body: MessageBody | null | undefined = envelope.message
        const payload: MessageContent = { text: String(input) }
        // @ts-expect-error core does not expose a native Baileys event emitter
        connection.ev.on('messages.upsert', () => {})
        // @ts-expect-error core does not expose native Baileys credentials
        connection.authState.creds
        // @ts-expect-error message content cannot pretend numeric text is supported
        const invalid: MessageContent = { text: 123 }
        void [body, invalid]
        const { edit } = await reply(payload)
        await edit(String(input))
    }))
export const command = new Command().name('group').scope('group').action(({ chat }) => chat.subject)
const metadata: GroupMetadata = { id: '123@g.us', subject: 'Test', participants: [{ id: '1@lid', admin: 'admin' }] }
void metadata
