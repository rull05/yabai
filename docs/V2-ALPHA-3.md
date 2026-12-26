# v2.0.0-alpha.3 — Monorepo foundation

The package split is a source/layout change, not a new execution engine. The
alpha.2 plugin API and the alpha.1 transport behavior remain intact. The private
root coordinates npm workspaces; publishable packages are individually packable.

| Workspace | Published name | Responsibility |
| --- | --- | --- |
| `packages/yabai` | `yabai` | Framework, public transport contract and CLI |
| `packages/baileys-adapter` | `@yabaijs/baileys-adapter` | Native connection, pairing, authentication and normalization |
| `packages/memory-adapter` | `@yabaijs/memory-adapter` | Controlled offline transport |
| `packages/adapter-testkit` | `@yabaijs/adapter-testkit` | Shared Node test-runner conformance suite |
| `packages/create-yabai` | `create-yabai` | Project initializer |

Zapo is intentionally not added yet. It will be a new workspace after the
transport SDK is stabilized; no placeholder package or dependency is published.

## Dependency and build rules

- Core does not import or depend on any adapter or native SDK.
- Adapters import the public `yabai` or `yabai/transport` exports. No TypeScript
  path aliases point into another package's source or build artifacts.
- Adapters and testkit declare `yabai` as a peer; npm links the local matching
  workspace automatically. This release aligns versions and uses exact peer
  versions while the contract is unstable. Independent semver compatibility
  ranges can be introduced when the transport contract stabilizes.
- Each TypeScript package has an independent output directory and package
  manifest; the shared compiler configuration is `tsconfig.base.json`.
- Build core before adapters, using `npm run build:all` for a full build.
- Only the root `package-lock.json` is maintained. Do not install inside an
  adapter with `--prefix` or generate a separate adapter lockfile.

## Commands

From the root, with Node 24 or newer:

```sh
# Selective install, excluding Baileys and its adapter.
npm ci --workspace=yabai --workspace=@yabaijs/memory-adapter --workspace=@yabaijs/adapter-testkit --include-workspace-root
npm test
npm run test:workspace
npm run test:core
npm run test:declarations
npm run test:transport-package

# Full workspace install and native adapter tests.
npm ci
npm run build:all
npm run test:adapter-sdk
npm run test:scaffold

# Local tarballs (not the private root).
npm pack --workspace=yabai --ignore-scripts --pack-destination ..
npm pack --workspace=@yabaijs/baileys-adapter --ignore-scripts --pack-destination ..
```

The examples are not publishable workspaces. They resolve the root workspace
links when run inside this repository; `npm run example:basic` and
`npm run example:command-register` build the required packages first. Use
Node's built-in `.env` loader for these examples.

The conformance suite is shared via `@yabaijs/adapter-testkit`, and the SDK
smoke test packs it along with core and both adapters. Use a controlled fixture,
not a production WhatsApp account, for conformance tests.

## Release gates

The workspace graph/lockfile tests and packed-consumer smoke tests guard package
boundaries. A full registry-backed install, actual lockfile TypeScript build,
Baileys integration and live WhatsApp verification are required before declaring
production readiness. No npm publication is performed by this milestone.
