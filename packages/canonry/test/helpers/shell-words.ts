/** Split a command like a shell: quotes group words, and a `<placeholder>` is one word. */
export function shellWords(command: string): string[] {
  const words: string[] = []
  let current = ''
  let quote: string | null = null
  let inWord = false
  for (const char of command) {
    if (quote) {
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
