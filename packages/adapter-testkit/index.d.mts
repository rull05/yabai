import type { TransportAdapter, TransportMessage, TransportGroup, TransportReaction, TransportText, TransportReceipt } from 'yabai/transport'

export interface TransportFixture {
    adapter: TransportAdapter
    receive(message: TransportMessage): Promise<unknown>
    receiveBatch(messages: TransportMessage[]): Promise<unknown>
    drainOutbox(): (TransportText & TransportReceipt)[]
    reaction?(event: TransportReaction): void
    setGroup?(group: TransportGroup): void
}
export function testTransportConformance(name: string, fixture: () => TransportFixture): void
