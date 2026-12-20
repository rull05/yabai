import type { MaybeArray, Option, YabaiCommandPermissions, YabaiCommandScope } from '../types/index.js'

export interface RuntimeMetadata<Scope extends YabaiCommandScope> {
    prefix: MaybeArray<string> | false
    pattern: RegExp | undefined
    name: string
    description: string
    category: string
    tags: Set<string>
    aliases: Set<string>
    scope: Scope
    scopeHint?: string
    usage: Set<string>
    permissions: Set<YabaiCommandPermissions>
    options: Map<string, Option<any>>
    arguments: Map<string, Option<any>>
}
