import { Command, Yabai, t, describeSchemaTree, generateHelp, type ApplicationManifest, type SchemaTree, type TransportAdapter } from '../../packages/yabai/src/index.js'
declare const transport: TransportAdapter
const app = new Yabai({ transport }).model({ input: t.object({ value: t.int().required() }).required() }).command('check', seed => seed.arguments({ input: 'input' }).action(({ args }) => String(args.input.value)))
const manifest: ApplicationManifest = await app.getManifest()
const tree: SchemaTree = describeSchemaTree(t.array(t.int()).required())
const help: string = generateHelp(manifest, { scope: 'private' })
const generated: string = await app.getHelp()
// @ts-expect-error read-only snapshots
manifest.commands.push(new Command())
// @ts-expect-error invalid scope
await app.getHelp({ scope: 'all' })
// @ts-expect-error read-only schema tree
tree.type = 'string'
void [help, generated]
