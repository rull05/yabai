import { mkdir, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { FRAMEWORK_VERSION } from './manifest.js'

export const PROJECT_TEMPLATES = ['minimal', 'standard', 'modular', 'monorepo'] as const
export type ProjectTemplate = typeof PROJECT_TEMPLATES[number]
export type ScaffoldOptions = Readonly<{ template?: ProjectTemplate; framework?: string }>
const json = (value: unknown) => JSON.stringify(value, null, 2) + '\n'
const tsconfig = (declaration = false) => json({ compilerOptions: { target: 'ES2022', module: 'NodeNext', moduleResolution: 'NodeNext', rootDir: 'src', outDir: 'dist', strict: true, skipLibCheck: true, declaration }, include: ['src/**/*.ts'] })
const ignore = 'node_modules/\ndist/\nauth_info/\nstorage/\n.env\n.env.*\n!.env.example\n*.db\n*.db-*\n*.sqlite\n*.sqlite-*\n'
const boot = `import { createInspectionApp } from './app.js'\n\n// Replace the inspection transport with a WhatsApp adapter before connecting.\nconst app = createInspectionApp()\nconsole.log(await app.getManifest())\nconsole.log('Choose a WhatsApp transport adapter in src/index.ts before connecting.')\n`
const ping = `import { YabaiPlugin } from 'yabai'\n\nexport const ping: YabaiPlugin = new YabaiPlugin({ name: 'ping' })\n    .command('ping', seed => seed.description('Check availability').action('pong'))\n`
function appSource(imports: string, chain: string): string {
    return `import { Yabai, type TransportAdapter } from 'yabai'\n${imports}\nexport function createApp(transport: TransportAdapter) {\n    return new Yabai({ transport }).usePrefix('!')${chain}\n        .compile().prism()\n}\n\n// Inspection never opens a connection or creates credentials.\nexport function createInspectionApp() {\n    return createApp({ name: 'inspection', identity: { id: '1@lid' },\n        async start() { throw new Error('Choose a WhatsApp adapter before starting') },\n        async stop() {},\n        async sendText() { throw new Error('Inspection cannot send messages') }\n    })\n}\n`

}
function botPackage(name: string, framework: string, extra: Record<string, string> = {}) {
    return { name, version: '0.1.0', private: true, type: 'module', scripts: { build: 'tsc', start: 'node dist/index.js', inspect: 'yabai inspect --app dist/app.js', manifest: 'yabai manifest --app dist/app.js' }, dependencies: { yabai: framework, ...extra }, devDependencies: { typescript: '^7.0.2', '@types/node': '^26.1.2' } }
}
/** Write a new project only. Never install packages, connect, or overwrite an existing directory. */
export async function scaffoldProject(directory: string, options: ScaffoldOptions = {}): Promise<readonly string[]> {
    const root = resolve(directory), name = basename(root), template = options.template ?? 'minimal', framework = options.framework ?? FRAMEWORK_VERSION
    if (!PROJECT_TEMPLATES.includes(template)) throw new TypeError('Unknown project template')
    if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(name)) throw new TypeError('Project directory name must be a lowercase package name (letters, numbers, hyphens)')
    if (!framework || typeof framework !== 'string' || /[\x00-\x1f]/.test(framework)) throw new TypeError('Invalid framework dependency')
    const files = new Map<string, string>([['.gitignore', ignore]])
    const putBot = (base: string, pkgName: string, imports: string, chain: string, extra: Record<string, string> = {}) => {
        files.set(base + 'package.json', json(botPackage(pkgName, framework, extra)))
        files.set(base + 'tsconfig.json', tsconfig())
        files.set(base + 'src/app.ts', appSource(imports, chain))
        files.set(base + 'src/index.ts', boot)
    }
    if (template === 'minimal') {
        putBot('', name, '', `\n        .command('ping', seed => seed.description('Check availability').action('pong'))`)
    } else if (template === 'standard') {
        files.set('src/plugins/ping.ts', ping)
        putBot('', name, "import { ping } from './plugins/ping.js'\n", '\n        .use(ping)')
    } else if (template === 'modular') {
        files.set('src/modules/health/index.ts', ping)
        files.set('src/plugins/config.ts', `import { YabaiPlugin } from 'yabai'\nexport const config = new YabaiPlugin({ name: 'config' }).decorate('appName', ${JSON.stringify(name)})\n`)
        putBot('', name, "import { config } from './plugins/config.js'\nimport { ping } from './modules/health/index.js'\n", '\n        .use(config).use(ping)')
    } else {
        const shared = `@${name}/shared`, bot = `@${name}/bot`
        files.set('package.json', json({ name, private: true, version: '0.1.0', workspaces: ['packages/*', 'apps/*'], scripts: { build: `npm run build --workspace ${shared} && npm run build --workspace ${bot}`, start: `npm run start --workspace ${bot}`, inspect: `npm run inspect --workspace ${bot}`, manifest: `npm run manifest --workspace ${bot}` } }))
        files.set('packages/shared/package.json', json({ name: shared, version: '0.1.0', private: true, type: 'module', main: 'dist/index.js', types: 'dist/index.d.ts', scripts: { build: 'tsc' }, dependencies: { yabai: framework }, devDependencies: { typescript: '^7.0.2', '@types/node': '^26.1.2' } }))
        files.set('packages/shared/tsconfig.json', tsconfig(true))
        files.set('packages/shared/src/index.ts', ping)
        putBot('apps/bot/', bot, `import { ping } from ${JSON.stringify(shared)}\n`, '\n        .use(ping)', { [shared]: '*' })
    }
    files.set('README.md', `# ${name}\n\nYabai ${template} starter. Requires Node.js 24 (recommended) and npm.\n\n\`\`\`sh\nnpm install\nnpm run build\nnpm run inspect\nnpm start\n\`\`\`\n\nInspection loads declarations without creating credentials. Start previews the manifest until a WhatsApp adapter is configured in src/index.ts. Keep adapter credentials and storage private. The framework version must be available from your configured registry or a local tarball supplied with --framework.\n`)
    await mkdir(root) // EEXIST protects any existing project, including empty directories.
    for (const [relative, content] of files) {
        const target = join(root, relative)
        await mkdir(dirname(target), { recursive: true })
        await writeFile(target, content, { flag: 'wx' })
    }
    return Object.freeze([...files.keys()])
}
