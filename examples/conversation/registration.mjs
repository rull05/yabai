import { YabaiPlugin, t } from '../../dist/index.js'

const name = t.string().min(3).max(80).required()
const age = t.int().min(1).max(120).required()

// Each answer is a new command invocation. No scheduler slot is held between steps.
export const registration = new YabaiPlugin({ name: 'registration' })
    .command('register', seed => seed.scope('private').action(async ({ conversation, query }) => {
        const flow = conversation.workflow('registration:v1')
        const current = await flow.read()
        const input = query.trim()

        async function move(next, message) {
            const result = await flow.advance(current?.revision ?? null, next)
            if (result === 'applied') return message
            if (result === 'conflict') return 'Your registration changed. Send !register to check the current step.'
            // A redelivered answer must not send another success notification.
        }

        if (!current) {
            if (input) return 'Start with !register.'
            return move({ step: 'name', data: null }, 'What is your name? Send !register <name>.')
        }
        if (input === 'cancel') return move(null, 'Registration cancelled.')
        switch (current.step) {
            case 'name': {
                const parsed = name.safeParse(input)
                if (!parsed.success) return 'Send !register followed by a name of 3–80 characters.'
                return move({ step: 'age', data: parsed.value }, 'How old are you? Send !register <age>.')
            }
            case 'age': {
                const parsed = age.safeParse(input)
                if (!parsed.success) return 'Send !register followed by an age from 1 to 120.'
                const data = { name: name.parse(current.data), age: parsed.value }
                return move({ step: 'confirm', data }, 'Send !register yes to confirm or !register cancel to stop.')
            }
            case 'confirm':
                if (input !== 'yes') return 'Send !register yes or !register cancel.'
                return move(null, `Welcome, ${name.parse(current.data.name)}!`)
            default:
                throw new Error('Unknown registration step')
        }
    }))
