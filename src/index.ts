// Legacy entry point retains native Baileys codecs and default adapter.
import './baileys/register.js'
export * from './core.js'

// Native types belong to the native entry point only.
export type { NativeAuthState as AuthState } from './baileys/adapter.js'
