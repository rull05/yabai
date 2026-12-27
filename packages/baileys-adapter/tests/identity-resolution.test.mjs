import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createIdentityResolver } from '../dist/baileys/identity-resolution.js'
const pn = '100@s.whatsapp.net', lid = '1@lid'
const canonical = value => typeof value === 'string' && /^\d+@(lid|s\.whatsapp\.net)$/.test(value) ? value : undefined

test('native mapping resolves both directions, coalesces in-flight requests and preserves supplied aliases', async () => {
    let calls = 0, complete
    const resolve = createIdentityResolver({ getLIDForPN() { calls++; return new Promise(ok => { complete = ok }) }, async getPNForLID() { return pn } }, canonical)
    const a = resolve({ id: pn }), b = resolve({ id: pn })
    await Promise.resolve(); assert.equal(calls, 1)
    complete(lid)
    assert.deepEqual(await a, { id: lid, phone: pn }); assert.deepEqual(await b, await a)
    assert.deepEqual(await resolve({ id: lid }), { id: lid, phone: pn })
    assert.deepEqual(await resolve({ id: lid, phone: pn }), { id: lid, phone: pn })
})

test('unavailable, malformed, rejected and stalled mappings preserve a valid primary address', async () => {
    for (const getLIDForPN of [async () => null, async () => pn, async () => { throw Error('offline') }, () => new Promise(() => {})]) {
        const resolve = createIdentityResolver({ getLIDForPN }, canonical, 10)
        assert.deepEqual(await resolve({ id: pn }), { id: pn })
    }
})
