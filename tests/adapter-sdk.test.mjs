import assert from 'node:assert/strict'
import { test } from 'node:test'
import { MemoryAdapter } from '../packages/adapter-memory/dist/index.js'
import { testTransportConformance } from './conformance/transport.mjs'

const identity = { id: '9@lid' }

testTransportConformance('memory adapter', () => {
    const adapter = new MemoryAdapter({ identity })
    return {
        adapter,
        receive: message => adapter.receive(message),
        receiveBatch: messages => adapter.receiveBatch(messages),
        drainOutbox: () => adapter.drainOutbox(),
        reaction: event => adapter.reaction(event),
        setGroup: group => adapter.setGroup(group),
    }
})

test('memory adapter refuses concurrent starts and preserves message IDs across stop/start', async () => {
    const adapter = new MemoryAdapter({ identity, outboxCapacity: 1 })
    const ingress = { invalidateGroup() {} }
    const request = { chatId: '1@lid', text: 'hello', mentions: ['2@lid'] }
    await assert.rejects(adapter.sendText(request), /not connected/)
    await adapter.start(ingress)
    await assert.rejects(adapter.start(ingress), /already connected/)
    const first = await adapter.sendText(request)
    request.mentions.pop()
    await assert.rejects(adapter.sendText(request), /capacity/)
    assert.deepEqual(adapter.drainOutbox(), [{ ...request, mentions: ['2@lid'], id: first.id }])
    await adapter.stop()
    await adapter.stop()
    await assert.rejects(adapter.receive({}), /not connected/)
    await adapter.start(ingress)
    assert.notEqual((await adapter.sendText(request)).id, first.id)
    await adapter.stop()
})

test('memory adapter bounds group snapshots and does not share mutable fixture objects', async () => {
    const adapter = new MemoryAdapter({ identity, groupCapacity: 1 })
    const snapshot = { id: '123@g.us', subject: 'before', participants: [] }
    adapter.setGroup(snapshot)
    snapshot.subject = 'after'
    await adapter.start({ invalidateGroup() {} })
    const first = await adapter.groupMetadata(snapshot.id)
    assert.equal(first.subject, 'before')
    first.subject = 'mutated'
    assert.equal((await adapter.groupMetadata(snapshot.id)).subject, 'before')
    assert.throws(() => adapter.setGroup({ ...snapshot, id: '456@g.us' }), /capacity/)
    await assert.rejects(adapter.groupMetadata('456@g.us'), /no metadata/)
    await adapter.stop()
})
