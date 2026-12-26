import { fixtureTransport } from './helpers/transport.mjs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Command, Yabai, YabaiPlugin, t, lexCommand, parseFlags, bindArguments, quoteCommandArgument, ValidationError, stop } from '../dist/index.js'

const logger = { warn() {}, error({err}) { throw err } }
const conn = { logger }
const message = text => ({ text, kind: 'private', mentions: [], replies: [], async reply(value) { this.replies.push(value.text) }, clone(overrides = {}) { return { ...this, ...overrides } } })
const run = async (cmd, text) => { const msg = message(text); await cmd.handle({}, msg, conn, '!'); return msg.replies }

test('lexer preserves quotes, empty strings, escaped spaces and source ranges', () => {
    const query = String.raw`  "hello world" '' don't x\ y "a\"b" 'c\'d' C:\path --name="Ada Lovelace"`
    const { tokens, issues } = lexCommand(query)
    assert.deepEqual(issues, [])
    assert.deepEqual(tokens.map(t => t.value), ['hello world', '', "don't", 'x y', 'a"b', "c'd", 'C:\\path', '--name=Ada Lovelace'])
    for (const token of tokens) assert.equal(query.slice(token.start, token.end), token.raw)
    assert.equal(tokens[0].literal, true)
    assert.equal(tokens.at(-1).literal, false)
    assert.deepEqual(lexCommand('😀 z').tokens.map(t => [t.start, t.end]), [[0,2],[3,4]])
})

test('lexer groups structured JSON and preserves escaped JSON content', () => {
    const payload = String.raw`{ "items": [1, {"text": "a } [ \" b"}] }`
    const query = `--data=${payload} ["a b", 2] tail`
    const { tokens, issues } = lexCommand(query)
    assert.deepEqual(issues, [])
    assert.equal(tokens[0].value, '--data=' + payload)
    assert.deepEqual(JSON.parse(tokens[0].value.slice(7)), JSON.parse(payload))
    assert.equal(tokens[1].value, '["a b", 2]')
    assert.equal(tokens[2].value, 'tail')
})

test('lexer reports malformed syntax with exact spans and enforces resource limits', () => {
    for (const [query, start, message] of [['x "oops', 2, /Unterminated quoted/], ['abc\\', 3, /Incomplete escape/], ['--data={"a": ]}', 13, /Mismatched/], ['[1, 2', 0, /Unterminated structured/]]) {
        const { issues } = lexCommand(query)
        assert.equal(issues.length, 1)
        assert.equal(issues[0].start, start)
        assert.match(issues[0].message, message)
        assert.ok(issues[0].end > start)
    }
    assert.match(lexCommand('x'.repeat(1_000_001)).issues[0].message, /too long/)
    assert.match(lexCommand('x '.repeat(10_001)).issues[0].message, /Too many/)
    assert.match(lexCommand('['.repeat(65)).issues[0].message, /nesting limit/)
})

test('schema-aware options handle array accumulation, scalar overrides and negation', () => {
    const defs = { tags: t.array(t.string()).alias('t'), verbose: t.boolean().alias('v'), count: t.int().alias('n'), name: t.string(), 'no-name': t.boolean() }
    const parsed = parseFlags(String.raw`"hello world" --tags one "two words" -t=three -vn -4 --count=9 --no-verbose --no-name --name="" -- "--flag" -z`, defs)
    assert.deepEqual(parsed.errors, [])
    assert.deepEqual({...parsed.flags}, { tags: ['one','two words','three'], verbose: false, count: '9', 'no-name': true, name: '' })
    assert.deepEqual(parsed.rest, ['hello world','--flag','-z'])
    assert.match(parseFlags('--no-verbose=true', defs).errors[0], /does not take a value/)
    assert.match(parseFlags('--tags --verbose', defs).errors[0], /Missing value/)
})

test('literal flag-shaped values and quoted boolean words are not mistaken for flag syntax', () => {
    const parsed = parseFlags(String.raw`--verbose "false" --name "--other" \-literal "--" --count -.5`, { verbose: t.boolean(), name: t.string(), count: t.float() })
    assert.deepEqual(parsed.errors, [])
    assert.deepEqual({...parsed.flags}, { verbose: true, name: '--other', count: '-.5' })
    assert.deepEqual(parsed.rest, ['false', '-literal', '--'])
})

test('exact short aliases take precedence over clustered aliases; unsafe flags are rejected', () => {
    const defs = { multi: t.string().alias('ab'), a: t.boolean(), b: t.boolean() }
    const parsed = parseFlags('-ab value -a -b', defs)
    assert.deepEqual({...parsed.flags}, { multi: 'value', a: true, b: true })
    const invalid = parseFlags('--__proto__=x --arg.constructor=x --missing=x', defs)
    assert.equal(invalid.errors.length, 3)
    assert.equal(Object.getPrototypeOf(invalid.flags), null)
    assert.equal(Object.getPrototypeOf(invalid.named), null)
})

test('named positional fields, variadic and rest binding preserve field order', () => {
    const defs = { first: t.string().required(), second: t.string().required(), remainder: t.variadic(t.int()).required() }
    const parsed = parseFlags('one --arg.second="two words" 3 -4', {}, defs)
    assert.deepEqual(parsed.errors, [])
    assert.deepEqual({...bindArguments(parsed, Object.entries(defs)).values}, { first: 'one', second: 'two words', remainder: ['3','-4'] })
    const rest = { message: t.rest().required() }
    assert.equal(bindArguments(parseFlags('"hello world" -- -foo', {}, rest), Object.entries(rest)).values.message, 'hello world -foo')
    assert.match(parseFlags('--arg.first=a --arg.first=b', {}, defs).errors[0], /Duplicate named/)
    assert.equal(bindArguments(parseFlags('one extra', {}, defs), [['first', defs.first]], true).issues[0].start, 4)
})

test('argument grammar rejects nonterminal variadics and rest flags transactionally', () => {
    const cmd = new Command().arguments({ head: t.string(), rest: t.rest() })
    assert.throws(() => cmd.arguments({ after: t.string() }), /final positional/)
    assert.deepEqual([...cmd.meta.arguments.keys()], ['head','rest'])
    assert.throws(() => new Command().arguments({ items: t.array(t.string()), tail: t.string() }), /final positional/)
    assert.throws(() => new Command().options({ text: t.rest() }), /positional arguments only/)
    assert.throws(() => cmd.use(new Command().arguments({ tail: t.string() })), /final positional/)
    assert.throws(() => new Command().as('global').arguments({ rest: t.rest() }).mount(c => c.name('child').arguments({ tail: t.string() })), /final positional/)
})

test('command parser integrates composed schemas, decoded tokens, JSON and negation', async () => {
    const command = new Command().name('search')
        .model({ tags: t.variadic(t.string().required()).default([]) })
        .options({ count: t.int().default(10) }).options({ tags: 'tags', verbose: t.boolean().default(true) })
        .options({ data: t.json(t.object({ active: t.boolean().required() }).required()).required() })
        .arguments({ query: t.string().required() }).arguments({ rest: t.rest().default('') })
        .action(({ args, options }) => JSON.stringify({ query: args.query, rest: args.rest, tokens: [...args], count: options.count, tags: options.tags, verbose: options.verbose, active: options.data.active }))
    const [result] = await run(command, '!search "hello world" tail --tags nodejs typescript --tags="another tag" --no-verbose --data={ "active": true } --count=5 -- -literal')
    assert.deepEqual(JSON.parse(result), { query:'hello world',rest:'tail -literal',tokens:['hello world','tail','-literal'],count:5,tags:['nodejs','typescript','another tag'],verbose:false,active:true })
})

test('argument-only commands support names and preserve missing versus empty input', async () => {
    const cmd = new Command().name('run').arguments({ first: t.string().default('fallback'), items: t.variadic(t.string().required()).default([]) })
        .action(({ args }) => JSON.stringify([args.first,args.items]))
    assert.deepEqual(await run(cmd,'!run'), ['["fallback",[]]'])
    assert.deepEqual(await run(cmd,'!run "" "two words"'), ['["",["two words"]]'])
    assert.deepEqual(await run(cmd,'!run --arg.first="named first" x y'), ['["named first",["x","y"]]'])
})

test('invalid syntax follows guard, error and finalization lifecycle without action execution', async () => {
    const stages = []
    const cmd = new Command().name('run').guard(() => { stages.push('guard'); return true })
        .arguments({ word: t.string().required() })
        .onError((_, error) => { assert.ok(error instanceof ValidationError); assert.equal(error.errors[0].code, 'syntax'); assert.deepEqual(error.errors[0].path, ['query']); assert.equal(error.errors[0].start, 0); stages.push('error') })
        .onFinally((_, outcome) => { assert.equal(outcome.kind, 'failed'); assert.equal(outcome.stage,'validation'); stages.push('finally') })
        .action(() => assert.fail('invalid input executed'))
    await run(cmd,'!run "unterminated')
    assert.deepEqual(stages,['guard','error','finally'])
    const denied = new Command().name('deny').guard(() => stop('denied')).arguments({ word: t.string() }).action(() => assert.fail('guard bypass'))
    assert.deepEqual(await run(denied,'!deny "unterminated'), ['denied'])
    const raw = new Command().name('raw').action(({query}) => query)
    assert.deepEqual(await run(raw,'!raw "ordinary prose'), ['"ordinary prose'])
})

test('redirect argument arrays preserve literal boundaries; explicit query wins', async () => {
    const target = new Command().name('target').arguments({ words: t.variadic(t.string().required()).required() }).action(({args}) => JSON.stringify(args.words))
    const values = ['a b','--flag','', 'a"b', 'a\\b', '{ x }']
    const root = new Command().name('root').action(ctx => ctx.redirect(target,{args:values}))
    assert.deepEqual(await run(root,'!root'), [JSON.stringify(values)])
    const override = new Command().name('root').action(ctx => ctx.redirect(target,{args:values,query:'"new word"'}))
    assert.deepEqual(await run(override,'!root'), ['["new word"]'])
    assert.deepEqual(lexCommand(values.map(quoteCommandArgument).join(' ')).tokens.map(t => t.value), values)
})

test('nested matching remains literal while inherited and macro schemas use new grammar', async () => {
    const root = new Command().name('root').as('global').model({ tags: t.array(t.string().required()).default([]) })
        .options({ tags:'tags' }).mount(child => child.name('child').macro({ text: () => ({ arguments: { text: t.rest().required() } }) }).configure({text:true})
            .action(({args,options}) => JSON.stringify([args.text,options.tags])))
    assert.deepEqual(await run(root,'!root child "hello world" --tags a b'), ['["hello world",["a","b"]]'])
    assert.deepEqual(await run(root,'!root "child" hello'), [])
})

test('deterministic lexer round-trip covers randomized literal inputs', () => {
    let seed = 42
    const random = n => { seed = (Math.imul(seed,1664525) + 1013904223) >>> 0; return seed % n }
    const chars = ['a',' ', '\t','\n','\\','"',"'",'{','}', '[',']','-','=','😀']
    for (let i=0;i<500;i++) {
        const values = Array.from({length: random(6)}, () => Array.from({length: random(30)}, () => chars[random(chars.length)]).join(''))
        const parsed = lexCommand(values.map(quoteCommandArgument).join(' '))
        assert.deepEqual(parsed.issues, [])
        assert.deepEqual(parsed.tokens.map(t=>t.value), values)
    }
})

test('parser policies enforce scalar duplicates, single-value arrays and extra positional input', async () => {
    const defs = { count: t.int(), tags: t.array(t.string()), verbose: t.boolean() }
    const parsed = parseFlags('--tags a b --tags c --count 1 --count 2 --verbose --no-verbose', defs, {}, { duplicateScalars: 'error', arrayValues: 'single' })
    assert.deepEqual(parsed.flags.tags, ['a','c'])
    assert.deepEqual(parsed.rest, ['b'])
    assert.deepEqual(parsed.issues.map(x => x.path), [['options','count'],['options','verbose']])
    const root = new Command().name('root').as('global').parser({ rejectExtraArguments: true }).arguments({ word: t.string().required() })
        .onError((_, error) => error.errors[0].message).mount(c => c.name('child').action(({args}) => args.word))
    assert.deepEqual(await run(root,'!root child one two'), ['Unexpected positional arguments'])
    assert.deepEqual(await run(root,'!root child one'), ['one'])
    assert.throws(() => root.parser({ rejectExtraArguments: false }), /before mounting/)
    assert.throws(() => new Command().parser({ arrayValues: 'wrong' }), /Invalid parser policy/)
    assert.deepEqual(parseFlags('--arg.unknown=x', {}, {}).issues[0].path, ['args','unknown'])
    assert.match(parseFlags('-' + 'a'.repeat(65), {}).errors[0], /cluster/)
})


test('managed plugins propagate parser policies and structured model input', async () => {
    const values = [], errors = []
    const models = new YabaiPlugin({ name: 'parser-models' }).model({ tags: t.variadic(t.string().required()).default([]), query: t.string().required() })
    const feature = new YabaiPlugin({ name: 'parser-feature' }).use(models)
        .extend(seed => seed.parser({ arrayValues: 'single', rejectExtraArguments: true }))
        .command('search', seed => seed.arguments({ query: 'query' }).options({ tags: 'tags' })
            .onError((_, error) => { errors.push(error) }).action(({ args, options }) => { values.push([args.query, options.tags]) }))
    const log = { info() {}, warn() {}, error({err} = {}) { if (err) throw err }, trace() {}, debug() {}, child() { return this } }
    const app = new Yabai({ transport: fixtureTransport({ async connect() {}, async disconnect() {} }) }).useLogger(log).usePrefix('!').use(feature)
    const send = text => app.handle({ key: { remoteJid: '12345@s.whatsapp.net', id: 'test' }, message: { conversation: text } }, { logger: log })
    await app.run()
    try {
        await send('!search --tags a --tags "b c" "hello world"')
        await send('!search hello extra')
        assert.deepEqual(values, [['hello world', ['a','b c']]])
        assert.equal(errors.length, 1)
        assert.equal(errors[0].errors[0].code, 'argument')
    } finally { await app.stop() }
})
