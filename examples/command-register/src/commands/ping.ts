import { Command } from 'yabai'

export default new Command()
    .name('ping')
    .description('Replies with pong and the response time')
    .action(async (ctx) => {
        const start = performance.now()
        const msg = await ctx.reply('pong')
        const end = performance.now()
        await msg.edit(`Response time: ${(end - start).toFixed(2)} ms`)
    })