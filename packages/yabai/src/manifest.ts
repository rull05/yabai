import type { IngressOptions } from './yabai/ingress.js'
import type { AnyCommand, MaybeArray, YabaiCommandScope, YabaiCommandPermissions } from './types/index.js'
import type { SchemaTree } from './schema-tree.js'
import type { ContextRequirementInfo, ContextMode } from './command/prism.js'
import type { ExecutionMode } from './command/compiler.js'
import type { ExecutionStage } from './command/control.js'
import type { LifecycleVisibility } from './command/scope.js'
import type { RatePolicy } from './command/policy.js'
import type { ConcurrencyPolicy, SchedulerConfiguration } from './scheduler.js'
import type { ParserPolicy } from './utils/flags.js'

export const MANIFEST_VERSION = 1 as const
export const FRAMEWORK_VERSION = '2.0.0-alpha.3.1' as const
export type ManifestField = Readonly<{ name: string; schema: SchemaTree }>
export type ManifestPlugin = Readonly<{ name: string; dependencies: readonly string[]; commands: readonly string[]; startHooks: number; stopHooks: number }>
export type ManifestCommand = Readonly<{
    path: readonly string[]
    name: string
    description: string
    category: string
    tags: readonly string[]
    usage: readonly string[]
    aliases: readonly string[]
    prefixes: readonly string[]
    scope: YabaiCommandScope
    visibility: LifecycleVisibility
    hidden: boolean
    permissions: readonly YabaiCommandPermissions[]
    routing: 'literal' | 'pattern' | 'custom' | 'none'
    arguments: readonly ManifestField[]
    options: readonly ManifestField[]
    models: readonly ManifestField[]
    macros: readonly string[]
    appliedMacros: readonly string[]
    parser: Readonly<Required<ParserPolicy>>
    context: ContextRequirementInfo
    execution: Readonly<{ stages: readonly ExecutionStage[]; handlers: number; guards: number; authorizers: number; finalizers: number; errorHooks: number; wrappers: number; hears: number }>
    policies: Readonly<{ rateLimits: readonly Omit<RatePolicy, 'response'>[]; concurrency: readonly ConcurrencyPolicy[]; timeoutMs?: number }>
}>
export type ApplicationManifest = Readonly<{
    manifestVersion: typeof MANIFEST_VERSION
    frameworkVersion: string
    application: 'standalone' | 'managed'
    executionMode: ExecutionMode
    contextMode: ContextMode
    transport?: import('./transport/contract.js').TransportInfo
    scheduler?: SchedulerConfiguration
    ingress?: Readonly<Required<IngressOptions>>
    plugins: readonly ManifestPlugin[]
    models: readonly ManifestField[]
    macros: readonly string[]
    commands: readonly ManifestCommand[]
}>
export type HelpOptions = Readonly<{ scope?: 'group' | 'private'; includeRestricted?: boolean; category?: string }>

/** Registry order and positional field order are deliberately retained. */
export function describeCommands(commands: Iterable<readonly [string, AnyCommand]>, prefix: MaybeArray<string>): readonly ManifestCommand[] {
    const result: ManifestCommand[] = []
    const seen = new Set<AnyCommand>()
    const visit = (command: AnyCommand, path: string[], inheritedPrefixes?: readonly string[], rootRouting?: ManifestCommand['routing']) => {
        if (seen.has(command) || path.length > 64 || result.length >= 10_000) throw new RangeError('Command tree is cyclic, shared, or exceeds manifest limits')
        seen.add(command)
        const declaration = command.getManifestDeclaration(path, prefix, inheritedPrefixes, rootRouting)
        result.push(declaration)
        for (const [name, child] of Object.entries(command.getSubcommands()) as [string, AnyCommand][]) {
            visit(child, [...declaration.path, name], declaration.prefixes, declaration.routing)
        }
    }
    for (const [name, command] of commands) visit(command, [name])
    return Object.freeze(result)
}

// Do not interpolate control characters from application metadata into terminal output.
export function printable(value: string): string { return value.replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, ' ') }
export function generateHelp(manifest: ApplicationManifest, options: HelpOptions = {}): string {
    if (options.scope !== undefined && options.scope !== 'group' && options.scope !== 'private') throw new TypeError('Invalid help scope')
    const lines: string[] = []
    for (const command of manifest.commands) {
        if (command.hidden || command.routing !== 'literal' || !command.execution.handlers || !command.prefixes.length) continue
        if (command.scope !== 'all' && command.scope !== options.scope) continue
        if (options.category !== undefined && command.category !== options.category) continue
        const restricted = command.execution.guards > 0 || command.execution.authorizers > 0 || command.execution.hears > 0 || command.permissions.some(p => p !== 'all')
        if (restricted && !options.includeRestricted) continue
        const path = (command.prefixes[0] ?? '') + command.path.join(' ')
        const args = command.arguments.map(({ name, schema }) => {
            const label = name + (schema.type === 'array' || schema.type === 'rest' ? '...' : '') + ':' + schema.type
            return schema.presence === 'required' ? `<${label}>` : `[${label}]`
        })
        const flags = command.options.map(({ name, schema }) => {
            const label = `--${name}` + (schema.type === 'boolean' ? '' : ` <${schema.type}>`)
            return schema.presence === 'required' ? label : `[${label}]`
        })
        lines.push(printable([path, ...args, ...flags].join(' ') + (restricted ? ' (restricted)' : '')))
        if (command.description) lines.push('  ' + printable(command.description))
        if (command.aliases.length && command.path.length === 1) lines.push('  Aliases: ' + command.aliases.map(printable).join(', '))
        for (const field of command.options) if (field.schema.alias) lines.push('  ' + printable(`--${field.name} alias: ${field.schema.alias.length === 1 ? '-' : '--'}${field.schema.alias}`))
        for (const field of [...command.arguments, ...command.options]) if (field.schema.description) lines.push('  ' + printable(field.name + ': ' + field.schema.description))
    }
    return lines.join('\n')
}
