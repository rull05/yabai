import assert from 'node:assert/strict'
import { test } from 'node:test'
import { t, validateOption, ValidationError } from '../packages/yabai/dist/options.js'

const invalid = (schema, value, code, config) => {
  const result = schema.safeParse(value, config)
  assert.equal(result.success, false)
  assert.equal(result.errors[0].code, code)
  assert.equal(Object.hasOwn(result, 'value'), false)
}

test('immutable builders isolate branches and presence changes', () => {
  const base = t.string()
  const required = base.required().min(2).alias('s')
  const optional = required.optional()
  assert.ok(Object.isFrozen(base) && Object.isFrozen(required) && Object.isFrozen(required.meta))
  assert.equal(base.parse(undefined), undefined)
  assert.equal(base.parse('x'), 'x')
  assert.equal(base.meta.alias, undefined)
  invalid(required, undefined, 'required')
  invalid(required, 'x', 'min_length')
  assert.equal(optional.parse(undefined), undefined)
  invalid(optional, 'x', 'min_length')
  assert.equal(required.parse('ok'), 'ok')
})

test('presence only treats undefined as absent; defaults are validated and removable', () => {
  const schema = t.int().min(1).default(2)
  assert.equal(schema.parse(undefined), 2)
  invalid(schema, null, 'integer')
  invalid(schema, '', 'integer')
  invalid(schema.default(0), undefined, 'min')
  invalid(schema.default(4).max(3), undefined, 'max')
  invalid(schema.required(), undefined, 'required')
  assert.equal(schema.optional().parse(undefined), undefined)
  assert.equal(t.string().required().parse(''), '')
  assert.equal(t.literal('').required().parse(''), '')
  invalid(t.string().required().nonempty(), '', 'min_length')
  assert.throws(() => t.int().default(undefined), TypeError)
})

test('string normalization, refinements, and regexes are deterministic', () => {
  const re = /^abc$/g
  re.lastIndex = 2
  const schema = t.string().trim().length(3).pattern(re).refine(value => value === 'abc', 'Not abc')
  for (let i = 0; i < 5; i++) assert.equal(schema.parse(' abc '), 'abc')
  assert.equal(re.lastIndex, 2)
  invalid(schema, 'xyz', 'refinement')
  const fail = t.string().refine(() => false, 'bad').error(message => `custom: ${message}`)
  assert.throws(() => fail.parse('x'), error => error instanceof ValidationError && error.message === 'custom: bad')
  assert.throws(() => t.string().refine(() => { throw new TypeError('bug') }).safeParse('x'), /bug/)
})

test('invalid schema configuration fails immediately', () => {
  for (const value of [NaN, Infinity, -1, 1.5]) assert.throws(() => t.string().min(value), RangeError)
  assert.throws(() => t.int().min(1.5), RangeError)
  assert.throws(() => t.int().max(Number.MAX_SAFE_INTEGER + 1), RangeError)
  assert.throws(() => t.float().max(Infinity), RangeError)
  assert.throws(() => t.int().min(10).max(9), RangeError)
  assert.throws(() => t.string().max(0).nonempty(), RangeError)
  assert.throws(() => t.literal(), TypeError)
  assert.throws(() => t.string().alias('constructor'), TypeError)
  assert.throws(() => t.url().protocols([]), TypeError)
})

test('integers reject precision loss, coercion, nonintegers, and overflow', () => {
  const schema = t.int().required()
  for (const value of ['9007199254740993', '9'.repeat(400), 9007199254740992, '1e3', '1.0', '0xff', true, null, NaN, Infinity, 1.5]) invalid(schema, value, 'integer')
  for (const [value, expected] of [[' -42 ', -42], ['+42', 42], [Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER], ['0', 0]]) assert.equal(schema.parse(value), expected)
})

test('float uses decimal syntax and finite numbers only', () => {
  const schema = t.number().required()
  for (const value of ['0xff', '0b11', '0o10', '1e999', ' ', '', false, null, NaN, Infinity, '1_000']) invalid(schema, value, 'number')
  for (const [value, expected] of [['-.5', -.5], ['+.5e2', 50], ['1.', 1], ['1e-3', .001], [0, 0]]) assert.equal(schema.parse(value), expected)
})

test('booleans have identical standalone, positional and flag presence semantics', () => {
  const schema = t.boolean()
  assert.equal(schema.parse(undefined), undefined)
  assert.equal(schema.default(false).parse(undefined), false)
  invalid(schema.required(), undefined, 'required')
  for (const value of [true, 1, ' TRUE ', 'yes', '1', 'on']) assert.equal(schema.parse(value), true)
  for (const value of [false, 0, ' FALSE ', 'no', '0', 'off']) assert.equal(schema.parse(value), false)
  for (const value of ['', 'maybe', 2, null]) invalid(schema, value, 'boolean')
})

test('literal schemas preserve exact values and validate defaults', () => {
  const schema = t.literal('fast', 'slow').default('fast')
  assert.equal(schema.parse(undefined), 'fast')
  assert.equal(schema.parse('slow'), 'slow')
  invalid(schema, 'FAST', 'literal')
  invalid(schema.default('other'), undefined, 'literal')
  assert.deepEqual(validateOption(schema, 'fast'), { success: true, value: 'fast', errors: [] })
})

test('URL schemas reject unsafe schemes and credentials by default and use stable regexes', () => {
  const re = /^https:\/\/example\.com/g
  const schema = t.url({ pattern: re }).required()
  for (let i = 0; i < 5; i++) assert.equal(schema.parse('https://example.com/a'), 'https://example.com/a')
  assert.equal(re.lastIndex, 0)
  for (const value of ['https:example.com', 'https:///example.com', 'https://ex ample.com', 'https://example.com/a\nb', 'not a URL']) invalid(t.url(), value, 'url')
  for (const value of ['javascript:alert(1)', 'file:///tmp/a', 'ftp://example.com']) invalid(t.url(), value, 'protocol')
  invalid(t.url(), 'https://user:pass@example.com', 'credentials')
  assert.equal(t.url({ allowCredentials: true }).parse('https://user:pass@example.com'), 'https://user:pass@example.com')
  assert.equal(t.url().protocols(['FTP']).parse('ftp://example.com'), 'ftp://example.com')
  assert.equal(t.url({ encode: true }).parse('https://example.com/a'), 'https%3A%2F%2Fexample.com%2Fa')
  invalid(t.url().default('invalid'), undefined, 'url')
})

test('user lookup validates explicit mentions, phone aliases, and opt-in context fallback', () => {
  const sender = { lid: '123:4@lid', jid: '456@s.whatsapp.net', pn: '456' }
  const quoted = { jid: '789@s.whatsapp.net', pn: '789' }
  const context = { mentions: [sender], quoted: { sender: quoted } }
  const schema = t.user()
  assert.equal(schema.parse('@123', { context }), sender)
  assert.equal(schema.parse('@456', { context }), sender)
  invalid(schema, '@999', 'user_not_found', { context })
  invalid(schema, 'bad', 'mention', { context })
  invalid(schema, '@123', 'context')
  assert.equal(schema.parse(undefined, { context }), undefined)
  assert.equal(schema.fromContext().required().parse(undefined, { context }), sender)
  assert.equal(schema.fromContext().parse(undefined, { context: { ...context, mentions: [] } }), quoted)
  invalid(schema.fromContext().required(), undefined, 'required', { context: { mentions: [], quoted: null } })
  assert.throws(() => schema.default(sender), TypeError)
})
