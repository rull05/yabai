import type { TransportIdentity } from 'yabai/transport'

interface MappingStore {
    getLIDForPN?(id: string): Promise<string | null | undefined>
    getPNForLID?(id: string): Promise<string | null | undefined>
}

/** Per-socket, bounded in-flight lookups. The native store owns persistent mappings. */
export function createIdentityResolver(store: MappingStore | undefined, canonical: (id?: string | null) => string | undefined, timeoutMs = 250) {
    const pending = new Map<string, Promise<TransportIdentity>>()
    return (identity: TransportIdentity): Promise<TransportIdentity> => {
        if (!store || identity.phone) return Promise.resolve(identity)
        const id = identity.id
        const isLid = id.endsWith('@lid')
        const lookup = isLid ? store.getPNForLID : store.getLIDForPN
        if (!lookup) return Promise.resolve(identity)
        const existing = pending.get(id)
        if (existing) return existing
        // Do not start unlimited native work when the store stalls.
        if (pending.size >= 32) return Promise.resolve(identity)
        let timer: ReturnType<typeof setTimeout> | undefined
        const native = Promise.resolve().then(() => lookup.call(store, id)).then(value => {
            const alias = canonical(value)
            if (isLid && alias?.endsWith('@s.whatsapp.net')) return { id, phone: alias }
            if (!isLid && alias?.endsWith('@lid')) return { id: alias, phone: id }
            return identity
        }).catch(() => identity)
        const result = Promise.race([native, new Promise<TransportIdentity>(resolve => {
            timer = setTimeout(() => resolve(identity), timeoutMs)
        })])
        pending.set(id, result)
        // Keep the slot occupied until native work settles, even after the public timeout.
        void native.finally(() => { clearTimeout(timer); pending.delete(id) })
        return result
    }
}
