import "dotenv/config.js"
import { Yabai, Command } from 'yabai'
import { useMultiFileAuthState } from 'baileys'
import path from "node:path"

const auth = await useMultiFileAuthState('auth_info')

const bot = new Yabai({ auth })
  .withOptions({ prefix: '!' })
  .usePairing({
    number: process.env.BOT_NUMBER!,
    onCode(code) {
      console.log('Pairing code:', code)
    }
  })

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