import { Command, Yabai, t } from '../../packages/yabai/src/index.js'

declare const app: Yabai
app.on('group.join', event => event.participantIds.map(id => id.toUpperCase()))
app.on('reaction', event => {
    // @ts-expect-error a reaction is not a group membership update
    event.participantIds
})
new Command().action(async ({ conversation }) => {
    const age: number = await conversation.ask('Age?', t.int().required())
    // @ts-expect-error inferred answer is not a string
    const text: string = await conversation.ask('Age?', t.int().required())
    return String(age) + text
})
// @ts-expect-error the conversation handle is reserved
new Command().decorate('conversation', {})

new Command().action(async ({ conversation }) => {
    const emoji: string = await conversation.waitForReaction('poll', { filter: text => text === '👍' })
    // @ts-expect-error reaction collectors require a target message ID
    await conversation.waitForReaction()
    return emoji
})

import { MemoryConversationStore, type ConversationResult, type ConversationSnapshot } from '../../packages/yabai/src/index.js'

export const workflows = app.useConversationStore(new MemoryConversationStore(), 'example')
    .command('register', seed => seed.action(async ({ conversation }) => {
        const registration = conversation.workflow('register')
        const snapshot: ConversationSnapshot | null = await registration.read()
        const result: ConversationResult = await registration.advance(snapshot?.revision ?? null, {
            step: 'confirm', data: { names: ['Ada'], age: 28, active: true },
        }, { authorize: async () => true, ttl: 60000 })
        // @ts-expect-error JavaScript functions cannot be persisted
        await registration.advance(null, { step: 'later', data: () => 1 })
        // @ts-expect-error only a revision token (or null for creation) is accepted
        await registration.advance(5, null)
        return result
    }))
// @ts-expect-error shared stores require an application namespace
app.useConversationStore(new MemoryConversationStore())
