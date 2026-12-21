// Preserve ordinary upsert order while allowing a suspended handler to
// collect a later reply from its own (or another blocked) transport batch.
const scans = new WeakMap<object, Set<() => void>>()

export function notifyCollectorReady(app: object): void {
    for (const scan of scans.get(app) ?? []) scan()
}

export function watchBatch(app: object, scan: () => void): () => void {
    let batches = scans.get(app)
    if (!batches) scans.set(app, batches = new Set())
    batches.add(scan)
    return () => batches.delete(scan)
}
