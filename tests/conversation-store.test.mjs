import assert from 'node:assert/strict'
import { test } from 'node:test'
import { MemoryConversationStore } from '../packages/yabai/dist/conversation-store.js'

const start = {
    expected: null,
    messageId: 'start',
    next: { step: 'name', data: { tags: ['new'] } },
    ttl: 60_000,
}

test('memory workflows compare revisions atomically and snapshot both input and output', async () => {
    const store = new MemoryConversationStore()
    const initial = structuredClone(start)
    assert.equal(await store.commit('alice', initial), 'applied')
    initial.next.data.tags.push('mutated')
    const first = await store.read('alice')
    assert.deepEqual(first.data, start.next.data)
    first.data.tags.push('another mutation')
    assert.deepEqual((await store.read('alice')).data, start.next.data)
    assert.equal(await store.read('bob'), null)
    assert.equal(await store.commit('alice', { ...start, messageId: 'new' }), 'conflict')

    const next = { ...start, expected: first.revision, messageId: 'answer', next: { step: 'age', data: 'Ada' } }
    assert.deepEqual(await Promise.all([
        store.commit('alice', next),
        store.commit('alice', next),
        store.commit('alice', { ...next, messageId: 'other' }),
    ]), ['applied', 'duplicate', 'conflict'])
    const second = await store.read('alice')
    assert.equal(second.data, 'Ada')
    assert.notEqual(first.revision, second.revision)
    const reuse = { ...second, expiresAt: 0, revision: 'forged' }
    assert.equal(await store.commit('alice', { ...next, messageId: 'other', expected: second.revision, next: reuse }), 'applied')
    const third = await store.read('alice')
    assert.notEqual(third.revision, reuse.revision)
    assert.equal(third.data, second.data)
})

test('completion, recreation and expiry retain only the appropriate replay history', async t => {
    t.mock.method(Date, 'now', () => 1000)
    const store = new MemoryConversationStore(1)
    await store.commit('a', start)
    const first = await store.read('a')
    assert.equal(first.expiresAt, 61_000)
    const done = { messageId: 'done', expected: first.revision, next: null, ttl: 100 }
    assert.equal(await store.commit('a', done), 'applied')
    assert.equal(await store.read('a'), null)
    assert.equal(await store.commit('a', start), 'duplicate')
    assert.equal(await store.commit('a', done), 'duplicate')
    await assert.rejects(store.commit('b', start), /capacity exceeded/)
    assert.equal(await store.commit('a', { ...start, messageId: 'restart', ttl: 200 }), 'applied')
    assert.equal(await store.commit('a', done), 'duplicate')
    assert.equal(await store.commit('a', { ...done, messageId: 'stale' }), 'conflict')
    Date.now.mock.mockImplementation(() => 1199)
    assert.equal(await store.commit('a', start), 'duplicate')
    Date.now.mock.mockImplementation(() => 1200)
    assert.equal(await store.commit('b', start), 'applied')
    assert.equal(await store.read('a'), null)
    Date.now.mock.mockImplementation(() => 61_200)
    assert.equal(await store.read('b'), null)
    assert.equal(await store.commit('a', start), 'applied')
})

test('the replay window is the last 64 successful transitions for each key', async () => {
    const store = new MemoryConversationStore()
    for (let i = 0; i < 65; i++) {
        const expected = (await store.read('key'))?.revision ?? null
        assert.equal(await store.commit('key', { ...start, expected, messageId: String(i) }), 'applied')
    }
    const expected = (await store.read('key')).revision
    assert.equal(await store.commit('key', { ...start, expected, messageId: '1' }), 'duplicate')
    assert.equal(await store.commit('key', { ...start, expected, messageId: '0' }), 'applied')
})

test('invalid changes do not consume capacity or run user serializers', async () => {
    for (const capacity of [0, -1, 1.1, Infinity]) assert.throws(() => new MemoryConversationStore(capacity), RangeError)
    const store = new MemoryConversationStore(1)
    for (const key of ['', '  ', null, '👌'.repeat(1025)]) {
        await assert.rejects(store.read(key), TypeError)
        await assert.rejects(store.commit(key, start), TypeError)
    }
    for (const ttl of [0, 1.5, NaN, 2_147_483_648]) await assert.rejects(store.commit('key', { ...start, ttl }), RangeError)
    for (const invalid of [{ expected: '' }, { messageId: ' ' }, { next: null }, { next: { step: 'ok' } }]) {
        await assert.rejects(store.commit('key', { ...start, ...invalid }), TypeError)
    }
    let invoked = false
    await assert.rejects(store.commit('key', { ...start, get next() { invoked = true } }), TypeError)
    const cycle = {}
    cycle.self = cycle
    const unsafe = [
        cycle, undefined, NaN, Infinity, 1n, Symbol(), new Date(), Array(1), [undefined],
        { get id() { invoked = true } }, { toJSON() { invoked = true } }, new Proxy({}, { get() { invoked = true } }),
        { [Symbol()]: 0 }, Object.defineProperty({}, 'x', { value: 1 }),
        JSON.parse('{"__proto__":true}'), { prototype: {} }, { constructor: 1 },
    ]
    for (const data of unsafe) {
        await assert.rejects(store.commit('key', { ...start, next: { step: 'start', data } }))
    }
    assert.equal(invoked, false)
    assert.equal(await store.read('key'), null)
    const remainingBytes = 65_536 - Buffer.byteLength(JSON.stringify({ step: 's', data: '' }))
    const next = { step: 's', data: 'a'.repeat(remainingBytes - 1) + 'é' }
    await assert.rejects(store.commit('key', { ...start, next }), RangeError)
    next.data = 'a'.repeat(remainingBytes)
    assert.equal(await store.commit('other', { ...start, next }), 'applied')
})
