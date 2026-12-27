import assert from 'node:assert/strict'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { isBuiltin } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { SqliteConversationStore } from '../packages/yabai/dist/conversation-sqlite.js'

const options = { skip: !isBuiltin('node:sqlite') }
const start = { expected: null, messageId: 'm1', next: { step: 'confirm', data: { name: 'Ada' } }, ttl: 60_000 }

async function database(t) {
    const dir = await mkdtemp(join(tmpdir(), 'yabai-conversations-'))
    const path = join(dir, 'state.db')
    const stores = []
    t.after(async () => {
        for (const store of stores) store.close()
        await rm(dir, { recursive: true, force: true })
    })
    const open = async capacity => {
        const store = await SqliteConversationStore.open(path, capacity)
        stores.push(store)
        return store
    }
    return { open, path }
}

test('SQLite reopens snapshots and preserves consumed IDs even after completion', options, async t => {
    const { open } = await database(t)
    const first = await open()
    assert.equal(await first.commit('owner', start), 'applied')
    const saved = await first.read('owner')
    first.close()
    first.close()
    await assert.rejects(first.read('owner'), /closed/)
    await assert.rejects(first.commit('owner', start), /closed/)

    const resumed = await open()
    assert.deepEqual(await resumed.read('owner'), saved)
    assert.equal(await resumed.commit('owner', start), 'duplicate')
    const finish = { expected: saved.revision, messageId: 'm2', next: null, ttl: 60_000 }
    assert.equal(await resumed.commit('owner', finish), 'applied')
    resumed.close()

    const reopened = await open()
    assert.equal(await reopened.read('owner'), null)
    assert.equal(await reopened.commit('owner', finish), 'duplicate')
    assert.equal(await reopened.commit('owner', start), 'duplicate')
    assert.equal(await reopened.commit('owner', { ...start, messageId: 'm3' }), 'applied')
})

test('SQLite connections cannot overwrite a competing transition or replay an earlier answer', options, async t => {
    const { open } = await database(t)
    const left = await open()
    const right = await open()
    await left.commit('owner', start)
    const { revision } = await right.read('owner')
    const candidate = id => ({ ...start, expected: revision, messageId: id, next: { step: 'done', data: id } })
    const results = await Promise.all([left.commit('owner', candidate('a')), right.commit('owner', candidate('b'))])
    assert.deepEqual(results.toSorted(), ['applied', 'conflict'])
    const winner = results[0] === 'applied' ? 'a' : 'b'
    left.close()
    assert.equal((await right.read('owner')).data, winner)
    assert.equal(await right.commit('owner', candidate(winner)), 'duplicate')
})

test('SQLite capacity includes tombstones, rolls back rejected writes, and reclaims expired keys', options, async t => {
    const { open } = await database(t)
    await assert.rejects(open(0), /capacity/)
    const store = await open(1)
    await store.commit('owner', start)
    const { revision } = await store.read('owner')
    await store.commit('owner', { expected: revision, next: null, messageId: 'finish', ttl: 60_000 })
    await assert.rejects(store.commit('other', start), /capacity/)
    assert.equal(await store.commit('owner', { ...start, messageId: 'restart', ttl: 1 }), 'applied')
    await delay(10)
    assert.equal(await store.read('owner'), null)
    assert.equal(await store.commit('other', start), 'applied')
})

test('SQLite rejects damaged state instead of resetting ownership or logging stored text', options, async t => {
    const { DatabaseSync } = await import('node:sqlite')
    const { open, path } = await database(t)
    const store = await open()
    const editor = new DatabaseSync(path)
    try {
        await store.commit('owner', start)
        const replace = editor.prepare('UPDATE yabai_conversations_v1 SET record = ?')
        for (const damaged of ['{"name":"private"', '{}']) {
            replace.run(damaged)
            await assert.rejects(store.read('owner'), { message: 'Invalid conversation record' })
            await assert.rejects(store.commit('owner', start), { message: 'Invalid conversation record' })
        }
    } finally {
        editor.close()
    }
})


test('SQLite supports a caller-selected nested path and filename', options, async t => {
    const dir = await mkdtemp(join(tmpdir(), 'yabai-custom-db-'))
    t.after(() => rm(dir, { recursive: true, force: true }))
    const path = join(dir, 'custom', 'workflows', 'bot-state.sqlite')
    await assert.rejects(SqliteConversationStore.open({ path }))
    const store = await SqliteConversationStore.open({ path, createDirectory: true, capacity: 4 })
    try {
        assert.equal(await store.commit('owner', start), 'applied')
        assert.equal((await stat(path)).isFile(), true)
    } finally { store.close() }
    const reopened = await SqliteConversationStore.open(path)
    try { assert.equal((await reopened.read('owner')).step, 'confirm') } finally { reopened.close() }
})
