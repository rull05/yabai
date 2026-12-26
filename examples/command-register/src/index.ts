import "dotenv/config.js"
import { Yabai, Command } from 'yabai'
import { useMultiFileAuthState } from 'baileys'
import { createTransport } from '@yabaijs/baileys-adapter'
import path from "node:path"

const auth = await useMultiFileAuthState('auth_info')
const number = process.env.BOT_NUMBER
const transport = createTransport({
  auth,
  ...(number ? { pairing: { number, onCode: (code: string) => console.log('Pairing code:', code) } } : {})
})

const bot = new Yabai({ transport }).withOptions({ prefix: '!' })

const sayCommand = new Command()
  .name('say')
  .description('Replies with the same message')
  .action(async (ctx) => {
    ctx.reply(ctx.text)
  })

bot.register(sayCommand)

// Load commands from the ./commands directory
const commandsDir = path.join(import.meta.dirname, 'commands')
await bot.loadCommandsFrom(commandsDir)

bot.run()