import 'dotenv/config.js'
import { Yabai } from 'yabai'
import { useMultiFileAuthState } from 'baileys'
import { createTransport } from '@yabaijs/baileys-adapter'

const auth = await useMultiFileAuthState('auth_info')
const number = process.env.BOT_NUMBER
const transport = createTransport({
  auth,
  ...(number ? { pairing: { number, onCode: (code: string) => console.log('Pairing code:', code) } } : {})
})

new Yabai({ transport })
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