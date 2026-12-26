// Lifecycle-only adapter for isolated framework tests that inject a mock connection
// directly into handle(). Transport behavior itself is covered by conformance tests.
export function fixtureTransport({ connect, disconnect } = {}) {
    return {
        name: 'fixture', identity: { id: '999@s.whatsapp.net' },
        async start() { await connect?.() },
        async stop(error) { await disconnect?.(error) },
        async sendText() { throw new Error('Use the test connection for direct dispatch') },
    }
}
