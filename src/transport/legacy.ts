import type { RuntimeConnectionLifecycle } from './types.js'
import type { Yabai } from '../yabai/yabai.js'
let factory: ((app: Yabai<any, any>) => RuntimeConnectionLifecycle) | undefined
/** @internal Installed by the legacy entry point, not by the portable core. */
export function installLegacyAdapter(create: NonNullable<typeof factory>): void { factory = create }
export function legacyAdapter(app: Yabai<any, any>): RuntimeConnectionLifecycle {
    if (!factory) throw new Error('Native Baileys authentication requires the yabai entry point; use a TransportAdapter with yabai/core')
    return factory(app)
}
