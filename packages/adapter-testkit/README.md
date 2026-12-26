# @yabaijs/adapter-testkit

Node test-runner conformance helpers for normalized Yabai transports. The fixture factory returns a fresh adapter plus controlled event injection and captured outbound text requests. Optional reaction and group controls enable additional tests. Run the suite with `node --test` from an adapter project. No WhatsApp connection is opened by the testkit itself; fixtures must provide a controlled transport.

```js
import { testTransportConformance } from '@yabaijs/adapter-testkit'
import { createFixture } from './fixture.mjs'

testTransportConformance('my adapter', createFixture)
```
