import * as native from 'baileys'
import { buildAdapter } from './adapter.js'
import { installNativeProtocol } from '../transport/protocol.js'
import { installLegacyAdapter } from '../transport/legacy.js'
installNativeProtocol(native)
installLegacyAdapter(buildAdapter)
