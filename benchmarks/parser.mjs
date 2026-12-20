import assert from 'node:assert/strict'
import { performance } from 'node:perf_hooks'
import { t, lexCommand, parseFlags, bindArguments } from '../dist/index.js'

const options = { count: t.int().alias('n'), verbose: t.boolean().alias('v'), tags: t.array(t.string().required()), data: t.json(t.object({ active: t.boolean().required() }).required()) }
const argumentsDef = { query: t.string().required(), tail: t.rest().default('') }
const entries = Object.entries(argumentsDef)
const simple = 'hello --count 5 --verbose false'
const structured = '"hello world" tail --count=5 --tags nodejs typescript --tags="another tag" --no-verbose --data={ "active": true } -- -literal'
const median = xs => [...xs].sort((a,b) => a-b)[Math.floor(xs.length/2)]
function measure(label, operation, iterations = 30_000) {
    for (let i=0;i<2000;i++) operation()
    const rounds = []
    for (let r=0;r<5;r++) {
        const start = performance.now()
        for (let i=0;i<iterations;i++) operation()
        rounds.push((performance.now()-start)*1000/iterations)
    }
    console.log(JSON.stringify({ workload: label, iterations, medianUs: +median(rounds).toFixed(3) }))
}
function parse(query) {
    const parsed = parseFlags(query, options, argumentsDef)
    assert.equal(parsed.issues.length, 0)
    return bindArguments(parsed, entries)
}
assert.equal(parse(simple).values.query, 'hello')
assert.equal(parse(structured).values.tail, 'tail -literal')
console.log(`Node ${process.version}; median of five rounds; lexer/parser only, no schema validation or network`)
measure('simple lexer', () => lexCommand(simple))
measure('structured lexer', () => lexCommand(structured))
measure('simple flags + positional binding', () => parse(simple))
measure('structured flags + positional binding', () => parse(structured))
