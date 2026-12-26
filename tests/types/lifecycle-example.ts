import { Command, t, stop } from '../../packages/yabai/src/index.js'

export const kick = new Command()
    .name('kick')
    .scope('group')
    .guard(({ sender }) => sender.isAdmin() || stop('Permission denied'))
    .arguments({ target: t.user().fromContext().required() })
    .authorize(({ chat, args }) => chat.bot.isAdmin() &&
        !(args.target.lid && args.target.lid === chat.bot.lid) &&
        !(args.target.jid && args.target.jid === chat.bot.jid))
    .cooldown({ duration: 5_000, scope: 'sender', response: 'Please wait' })
    .action(async ({ chat, args }) => {
        const address = args.target.lid ?? args.target.jid
        return address && await chat.kick(address) ? 'User removed' : 'Unable to remove user'
    })

// Keep the example exported: declaration emit must preserve the command's
// public type without naming a nested Baileys dependency.
export const directResponse = new Command().name('ping').action('pong')
export const typedResponse = new Command().name('count').state('count', 0)
    .action(({ store }) => ++store.count)

type Assert<T extends true> = T
type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false
type DirectResult = Assert<Equal<ReturnType<typeof directResponse['~Metadata']['handler']>, Promise<'pong'>>>
type TypedResult = Assert<Equal<ReturnType<typeof typedResponse['~Metadata']['handler']>, number>>
