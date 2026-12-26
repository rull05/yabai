import { Command, t, validateOption } from '../../packages/yabai/src/index.js'
import type { InferOption, InferOptions, YabaiSender, YabaiMessageKind } from '../../packages/yabai/src/index.js'
import type { StringOption } from '../../packages/yabai/src/options.js'

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false
type Assert<T extends true> = T
const base = t.string()
const required = base.required().trim().min(2)
const optional = required.optional()
const defaulted = t.int().default(3).min(1)
const literal = t.literal('a', 'b').default('a')
const user = t.user().fromContext().required()
type A = Assert<Equal<InferOption<typeof base>, string | undefined>>
type B = Assert<Equal<InferOption<typeof required>, string>>
type C = Assert<Equal<InferOption<typeof optional>, string | undefined>>
type D = Assert<Equal<InferOption<typeof defaulted>, number>>
type E = Assert<Equal<InferOption<typeof literal>, 'a' | 'b'>>
type F = Assert<Equal<InferOption<typeof user>, YabaiSender<YabaiMessageKind>>>
type G = Assert<Equal<InferOptions<'all', { readonly count: typeof defaulted; readonly text: typeof base }>, { count: number; text: string | undefined }>>
const parsed: number = defaulted.parse(undefined)
const result = validateOption(literal, 'b')
if (result.success) { const value: 'a' | 'b' = result.value }
else { const value: undefined = result.value }
// @ts-expect-error optional parsing can produce undefined
const missing: string = base.parse(undefined)
// @ts-expect-error literal default must belong to the union
t.literal('a', 'b').default('c')
// @ts-expect-error numeric defaults must be numbers
t.int().default('3')
// @ts-expect-error empty literal schema is invalid
t.literal()
// @ts-expect-error users may not have arbitrary defaults
t.user().default(undefined)
// @ts-expect-error async predicates are unsupported
t.string().refine(async () => true)
// @ts-expect-error explicit generic state cannot be forged through constructor
const forged = new (null as unknown as typeof StringOption)<'required'>()
// @ts-expect-error metadata is read-only
base.meta.required = true
new Command().name('types').options({ count: defaulted, mode: literal, verbose: t.boolean() })
  .arguments({ text: required, user })
  .action(ctx => {
    const count: number = ctx.options.count
    const mode: 'a' | 'b' = ctx.options.mode
    const verbose: boolean | undefined = ctx.options.verbose
    const text: string = ctx.args.text
    const sender: YabaiSender<YabaiMessageKind> = ctx.args.user
    const id: string = sender.id
    const jid: string | undefined = sender.jid
    const lid: string | undefined = sender.lid
    const pn: string | undefined = sender.pn
    // @ts-expect-error linked ID may be unavailable
    const requiredLid: string = sender.lid
    // @ts-expect-error phone-number JID may be unavailable
    const requiredJid: string = sender.jid
    // @ts-expect-error phone number may be unavailable
    const requiredPn: string = sender.pn
    // @ts-expect-error optional flags can be absent
    const requiredFlag: boolean = ctx.options.verbose
    // @ts-expect-error count is numeric
    const wrong: string = ctx.options.count
  })

// @ts-expect-error duplicate option keys are not permitted
new Command().options({ count: t.int() }).options({ count: t.string() })
// @ts-expect-error duplicate positional names are not permitted
new Command().arguments({ word: t.string() }).arguments({ word: t.int() })
