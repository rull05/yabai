import { Command, Yabai, YabaiPlugin, type AuthState, type ContextMode, type ContextRequirementInfo } from '../../src/index.js'

declare const auth: AuthState
export const prismApp = new Yabai({ auth }).state('requests', 0).prism().compile()
    .command('ping', seed => seed.requires('basic').action(({ store, query }) => {
        store.requests++
        const input: string = query
        return input
    }))
const mode: ContextMode = prismApp.contextMode
// @ts-expect-error unsupported mode
prismApp.useContextMode('auto')
export const members = new Command().scope('group').requires('groupMetadata').action(({ chat }) => String(chat.participants().length))
const requirement: ContextRequirementInfo = members.getContextRequirements()
// @ts-expect-error requirement introspection is read-only
requirement.reason = 'explicit'
// @ts-expect-error unsupported dependency
members.requires('participants')
export const plugin = new YabaiPlugin({ name: 'prism' }).extend(seed => seed.macro({ metadata: () => ({ requires: 'groupMetadata' as const }) }))
new Yabai({ auth }).use(plugin).prism().command('metadata', seed => seed.configure({ metadata: true }).action('ready'))
// @ts-expect-error macros cannot downgrade requirements
new Command().macro({ unsafe: () => ({ requires: 'basic' }) })
