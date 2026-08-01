import 'dotenv/config.js'
import { Yabai } from 'yabai'
import { useMultiFileAuthState } from 'baileys'

const auth = await useMultiFileAuthState('auth_info')

new Yabai({ auth })
  .usePairing({
    number: process.env.BOT_NUMBER!,
    onCode(code) {
      console.log('Pairing code:', code)
    }
  })
  .onMessage(async (message) => {
    if (!message.key.fromMe) return
    if (message.text === 'ping') {
      const start = performance.now()
      const msg = await message.reply('pong')
      const end = performance.now()
      await msg.edit(`Response time: ${(end - start).toFixed(2)} ms`)
    }
  })
  .run()