/**
 * Split a command like a POSIX shell: quotes group words, a `<placeholder>` is
 * one word, and a backslash outside single quotes escapes the next character
 * (in double quotes, only one of $ ` " \). shellQuote writes a quote inside a
 * name as '\'', so a printed name with a quote needs the escape.
 */
export function shellWords(command: string): string[] {
  const words: string[] = []
  const chars = [...command]
  let current = ''
  let quote: string | null = null
  let inWord = false
  for (let index = 0; index < chars.length; index++) {
    const char = chars[index]!
    if (quote === '\'') {
      if (char === quote) quote = null
      else current += char
      continue
    }
    if (char === '\\' && index + 1 < chars.length) {
      const next = chars[index + 1]!
      if (quote === '"' && !'$`"\\'.includes(next)) {
        current += char
        continue
      }
      current += next
      index++
      inWord = true
      continue
    }
    if (quote === '"') {
      if (char === quote) quote = null
      else current += char
      continue
    }
    if (char === '\'' || char === '"') {
      quote = char
      inWord = true
      continue
    }
    if (/\s/.test(char)) {
      if (inWord) words.push(current)
      current = ''
      inWord = false
      continue
    }
    current += char
    inWord = true
  }
  if (inWord) words.push(current)
  return words
}
