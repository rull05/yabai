# Yabai

Yabai is a lightweight TypeScript framework for building WhatsApp bots and automation on top of Baileys.
It gives you a simple event-driven API for handling incoming messages, registering commands, and replying to users.

## Features

- Simple bot lifecycle with `run()` and `stop()`
- Message event handling via `onMessage()`
- Command registration and loading from folders
- Group and private chat helpers
- Pairing support for WhatsApp authentication
- Flexible auth integration with Baileys auth states

## Installation

```bash
npm install yabai baileys
```

If you are using the example auth helpers, you may also want the Baileys auth state utilities.

## Quick Start

```ts
import { Yabai } from 'yabai'
import { useMultiFileAuthState } from 'baileys'

const auth = await useMultiFileAuthState('auth_info')

new Yabai({ auth })
  .usePairing({
    number: '6281234567890',
    onCode(code) {
      console.log('Pairing code:', code)
    },
  })
  .onMessage(async (message) => {
    if (message.text === 'ping') {
      await message.reply('pong')
    }
  })
  .run()
```

## Registering Commands

You can register commands manually or load them from a folder.

```ts
import { Yabai, Command } from 'yabai'

const bot = new Yabai({ auth })

bot.register(
  new Command('help', async ({ message }) => {
    await message.reply('Available commands: ping, help')
  }),
)

await bot.loadCommandsFrom('./commands')
```

## Message Helpers

Yabai exposes a rich message object that supports:

- replying to messages
- editing sent messages
- reading text content
- handling group/private conversation context

## Example Project

A basic example is included in the repository under the examples folder.

```bash
npm run example:basic
```

## Build

```bash
npm run build
```

## Notes

Yabai is designed as a thin, expressive layer over Baileys. It focuses on making bot development straightforward while still leaving room for custom integrations and advanced behavior.
