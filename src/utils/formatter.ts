const backtick = '`'

/**
 * ### Code Block.
 * each params will be a new line
 * ```javascript
 * codeBlock('this is', 'a codeblock', 'example')
 * ```
 * #
 * ```markdown
 * this is
 * a codeblock
 * example
 * ```
 *
 *
 */
export const codeBlock = (...str: Array<string>) => {
  const _3 = backtick.repeat(3)
  return _3 + str.join('\n').trim() + _3
}

/**
 * ### Unordered List
 * ```javascript
 * ul('Apple', 'Banana', 'Orange')
 * ```
 * - Apple
 * - Banana
 * - Orange
 */
export const ul = (...str: Array<string>) => {
  return str
    .map((s) => `- ${s}`)
    .join('\n')
    .trimEnd()
}
/**
 * ### Ordered List
 * ```javascript
 * ol('Apple', 'Banana', 'Orange')
 * ```
 * 1. Apple
 * 2. Banana
 * 3. Orange
 */
export const ol = (...str: Array<string>) => {
  return str
    .map((s, i) => `${i + 1}. ${s}`)
    .join('\n')
    .trimEnd()
}
/**
 * ### Bold
 * ```js
 * bold('this is bold')
 * ```
 *
 * **this is bold**
 */
export const bold = (...str: string[]) => `*${str.join(' ').trimEnd()}*`

/**
 * ### Italic
 * ```js
 * italic('this is italic')
 * ```
 *
 * _this is italic example_
 */
export const italic = (str: string) => `_${str}_`

/**
 * ### Strike through
 * ```js
 * strike('this is strike')
 * ```
 * ~~this is strike~~
 */
export const strike = (str: string) => `~${str}~`

/**
 * ### Inline Code
 * ```js
 * inlineCode('this is inline code')
 * ```
 * `this is inline code`
 */
export const inlineCode = (str: string) => backtick + str + backtick
export const quote = (str: string) => `> ${str}`
export const cat = (...str: string[]) => str.join('\n')