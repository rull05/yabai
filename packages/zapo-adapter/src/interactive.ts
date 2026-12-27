import type { TransportInteractive } from 'yabai/transport'
import type { Proto } from 'zapo-js'

/** Translate the existing portable contract into native single-choice messages.
 * The SDK owns encoding, context, encryption and the companion business node.
 * Limits are conservative adapter policy, not a server compatibility guarantee. */
export function interactivePayload(request: TransportInteractive): Proto.IMessage {
    if (!request || (request.kind !== 'button' && request.kind !== 'list') ||
        typeof request.text !== 'string' || !request.text.trim() ||
        !Array.isArray(request.choices) || !request.choices.length) {
        throw new TypeError('Invalid Zapo interactive message')
    }
    const limit = request.kind === 'button' ? 3 : 10
    if (request.choices.length > limit) throw new RangeError(`Zapo ${request.kind} supports at most ${limit} choices in this adapter`)
    const ids = new Set<string>()
    const choices = Array.from(request.choices, choice => {
        if (!choice || typeof choice.id !== 'string' || !choice.id.length || choice.id.length > 256 ||
            /[\x00-\x1f\x7f]/.test(choice.id) || ids.has(choice.id) ||
            typeof choice.title !== 'string' || !choice.title.trim()) {
            throw new TypeError('Invalid Zapo interactive choice')
        }
        ids.add(choice.id)
        return { id: choice.id, title: choice.title }
    })
    // Protobuf enums: ButtonsMessage.HeaderType.EMPTY and Button.Type.RESPONSE
    // are 1; ListMessage.ListType.SINGLE_SELECT is 1 in the native declarations.
    if (request.kind === 'button') return { buttonsMessage: {
        contentText: request.text, headerType: 1,
        buttons: choices.map(choice => ({ buttonId: choice.id, buttonText: { displayText: choice.title }, type: 1 })),
    } }
    return { listMessage: {
        description: request.text, buttonText: 'Choose', listType: 1,
        sections: [{ rows: choices.map(choice => ({ rowId: choice.id, title: choice.title })) }],
    } }
}
