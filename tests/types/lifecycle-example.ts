import { Command, t, stop } from '../../src/index.js'

export const kick = new Command()
    .name('kick')
    .scope('group')
    .guard(({ sender }) => sender.isAdmin() || stop('Permission denied'))
    .arguments({ target: t.user().fromContext().required() })
    .authorize(({ chat, args }) => chat.bot.isAdmin() && args.target.id !== chat.bot.id)
    .cooldown({ duration: 5_000, scope: 'sender', response: 'Please wait' })
    .action(async ({ chat, args }) => {
        return await chat.kick(args.target.id) ? 'User removed' : 'Unable to remove user'
    })
