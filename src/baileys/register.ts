import * as native from 'baileys'
import { buildAdapter } from './adapter.js'
import { installNativeProtocol, type ProtocolCodec } from '../transport/protocol.js'
import { installLegacyAdapter } from '../transport/legacy.js'
// Native API compatibility is confined to this boundary. The core only sees
// the structural fields declared in its own compatibility types.
installNativeProtocol({
    jidDecode: native.jidDecode,
    jidNormalizedUser: native.jidNormalizedUser,
    isJidGroup: native.isJidGroup,
    isJidStatusBroadcast: native.isJidStatusBroadcast,
    isLidUser: native.isLidUser,
    areJidsSameUser: native.areJidsSameUser,
    getContentType: native.getContentType,
    normalizeMessageContent: native.normalizeMessageContent,
    generateMessageIDV2: native.generateMessageIDV2,
    downloadMediaMessage: native.downloadMediaMessage,
    pinTypes: native.proto.PinInChat.Type,
} as unknown as ProtocolCodec)
installLegacyAdapter(buildAdapter)
