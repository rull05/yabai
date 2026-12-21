import { Command, Yabai, t } from '../../src/index.js'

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
