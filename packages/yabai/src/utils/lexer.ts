/** Offsets are UTF-16 code-unit indices into the original query (end exclusive). */
export interface CommandToken {
    readonly value: string
    readonly raw: string
    readonly start: number
    readonly end: number
    /** A quoted/escaped/structured leading segment cannot introduce a flag. */
    readonly literal: boolean
}
export interface SyntaxIssue {
    readonly code: 'syntax' | 'flag' | 'argument'
    readonly path?: readonly string[]
    readonly message: string
    readonly start: number
    readonly end: number
}
export interface LexResult { tokens: CommandToken[]; issues: SyntaxIssue[] }
const MAX_QUERY = 1_000_000
const MAX_TOKENS = 10_000
const MAX_DEPTH = 64
const whitespace = (char: string) => /\s/.test(char)

/** Shell-like tokenization without shell expansion or execution. JSON groups stay intact. */
export function lexCommand(query: string): LexResult {
    const tokens: CommandToken[] = []
    const error = (message: string, start: number, end: number): LexResult => ({ tokens, issues: [{ code: 'syntax', message, start, end }] })
    if (query.length > MAX_QUERY) return error('Command query is too long', MAX_QUERY, query.length)
    // Ordinary commands use a low-allocation regex scan with exact spans.
    if (!/[\\"'\[{]/.test(query)) {
        for (const match of query.matchAll(/\S+/g)) {
            const start = match.index
            if (tokens.length >= MAX_TOKENS) return error('Too many command tokens', start, query.length)
            tokens.push({ value: match[0], raw: match[0], start, end: start + match[0].length, literal: false })
        }
        return { tokens, issues: [] }
    }
    let i = 0
    while (i < query.length) {
        while (i < query.length && whitespace(query[i])) i++
        if (i === query.length) break
        if (tokens.length >= MAX_TOKENS) return error('Too many command tokens', i, query.length)
        const start = i
        let value = '', literal = false
        let inlineStart = -1
        let seenEquals = false
        while (i < query.length && !whitespace(query[i])) {
            const char = query[i]
            const boundary = i === start || i === inlineStart
            // Quotes inside ordinary words are literal (e.g. don't). Quoted segments
            // may start a token or an inline flag value.
            if ((char === '"' || char === "'") && boundary) {
                if (i === start) literal = true
                const quoteStart = i++
                let closed = false
                while (i < query.length) {
                    const next = query[i++]
                    if (next === char) { closed = true; break }
                    if (next === '\\') {
                        if (i === query.length) return error('Incomplete escape', i - 1, i)
                        const escaped = query[i++]
                        // Preserve unfamiliar escapes (paths and regexes), while decoding
                        // escaped quotes and backslashes. No shell expansions.
                        value += escaped === char || escaped === '\\' ? escaped : '\\' + escaped
                    } else value += next
                }
                if (!closed) return error('Unterminated quoted string', quoteStart, query.length)
            } else if ((char === '{' || char === '[') && boundary) {
                if (i === start) literal = true
                const groupStart = i
                const stack: string[] = []
                let quoted = false, escaped = false
                do {
                    const next = query[i++]
                    if (quoted) {
                        if (escaped) escaped = false
                        else if (next === '\\') escaped = true
                        else if (next === '"') quoted = false
                    } else if (next === '"') quoted = true
                    else if (next === '{' || next === '[') {
                        stack.push(next === '{' ? '}' : ']')
                        if (stack.length > MAX_DEPTH) return error('Structured token nesting limit exceeded', groupStart, i)
                    } else if (next === '}' || next === ']') {
                        if (stack.pop() !== next) return error('Mismatched structured token delimiter', i - 1, i)
                    }
                } while (i < query.length && stack.length)
                if (stack.length || quoted) return error('Unterminated structured token', groupStart, query.length)
                value += query.slice(groupStart, i)
            } else if (char === '\\') {
                if (i === start) literal = true
                if (++i === query.length) return error('Incomplete escape', i - 1, i)
                const escaped = query[i++]
                value += whitespace(escaped) || ['\\', '"', "'", '-', '{', '['].includes(escaped) ? escaped : '\\' + escaped
            } else {
                if (char === '=' && !seenEquals) {
                    seenEquals = true
                    if (!literal && /^--?[^=]+$/.test(value)) inlineStart = i + 1
                }
                value += char
                i++
            }
        }
        tokens.push({ value, raw: query.slice(start, i), start, end: i, literal })
    }
    return { tokens, issues: [] }
}

/** Raw/no-schema commands keep accepting ordinary prose, even malformed shell syntax. */
export function commandTokens(query: string): string[] {
    if (!/[\\"'\[{]/.test(query)) return query.trim().split(/\s+/).filter(Boolean)
    const lexed = lexCommand(query)
    return lexed.issues.length ? query.trim().split(/\s+/).filter(Boolean) : lexed.tokens.map(token => token.value)
}

/** Encode literal arguments for a redirect, preserving token boundaries and flag-like values. */
export function quoteCommandArgument(value: string): string {
    return '"' + value.replace(/[\\"]/g, char => '\\' + char) + '"'
}
