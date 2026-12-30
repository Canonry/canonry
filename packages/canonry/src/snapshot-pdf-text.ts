import fontkit, { type Font } from '@pdf-lib/fontkit'
import bidiFactory, { type Bidi } from 'bidi-js'

// The package is CommonJS and its export is the factory itself, which its type declaration gets wrong.
const bidi = (bidiFactory as unknown as () => Bidi)()

/** Goes first on every line of a right-to-left paragraph. It has no shape: `bidiFontkit` reads it and leaves it out. */
export const RIGHT_TO_LEFT = '\u200F'
/** Keeps two letters of a Persian word from joining. It has no shape either. */
const NON_JOINER = '\u200C'

/** What to call letters the typeface does not have. The first match wins, so Japanese is asked before Han. */
const SCRIPT_LABELS: ReadonlyArray<readonly [letters: RegExp, label: string]> = [
  [/[\p{sc=Hiragana}\p{sc=Katakana}]/u, 'Japanese text'],
  [/\p{sc=Hangul}/u, 'Korean text'],
  [/\p{sc=Han}/u, 'Chinese or Japanese text'],
  ...['Thai', 'Devanagari', 'Bengali', 'Tamil', 'Telugu', 'Gujarati', 'Kannada', 'Malayalam', 'Khmer']
    .map(script => [new RegExp(`\\p{sc=${script}}`, 'u'), `${script} text`] as const),
  // DejaVu Sans has the letters of Arabic and Persian, and lacks some of Urdu, Pashto and the Quran.
  [/\p{sc=Arab}/u, 'Arabic-script text'],
  [/\p{L}/u, 'text in another script'],
]
/** Words in the Arabic script. Their letters join, so a word with one missing cannot be read: a phrase is printed whole or not at all. */
const ARABIC_PHRASE = '[\\p{sc=Arab}\\p{Mn}\\u200C]+(?: [\\p{sc=Arab}\\p{Mn}\\u200C]+)*'

/** One line of words, without what has no shape: control characters, half of a cut emoji, invisible marks. */
export function cleanText(text: string): string {
  return text
    .normalize('NFC')
    // AI answers are full of these two hyphens, and the built-in PDF fonts have neither.
    .replace(/[\u2010\u2011]/g, '-')
    .replace(/\s+/g, ' ')
    // A non-joiner stays where it does its work, between two letters of the Arabic script.
    .replace(/(?<!\p{sc=Arab})\u200C|\u200C(?!\p{sc=Arab})|(?!\u200C)[\p{Cc}\p{Cs}\p{DI}]/gu, '')
    .trim()
}

/** The characters of a text that a typeface with these letters cannot print, each once. */
export function lackingLetters(text: string, letters: ReadonlySet<number>): string[] {
  return [...new Set(text)].filter(letter => !letters.has(letter.codePointAt(0)!))
}

/** Signs in a circle or a box, such as \u246A and \u24C7. */
const ENCLOSED = /[\u2460-\u24FF\u3200-\u32FF\u{1F100}-\u{1F2FF}]/u

/** The text with each character the typeface lacks taken apart into plain ones: the rial sign \uFDFC into a word, wide \uFF21 into A. */
export function spellOut(text: string, letters: ReadonlySet<number>): string {
  return Array.from(text, letter => {
    const plain = letters.has(letter.codePointAt(0)!) ? letter : letter.normalize('NFKD')
    // Brackets take the place of the circle, or $5 with footnote 11 would read $511.
    return plain !== letter && ENCLOSED.test(letter) && !plain.startsWith('(') ? `(${plain})` : plain
  }).join('')
}

/** The text with what the typeface cannot print replaced by what it is, such as "[Japanese text]". */
export function labelGaps(text: string, letters: ReadonlySet<number>): string {
  const lacking = lackingLetters(text, letters)
  if (lacking.length === 0) return text
  const word = `[${lacking.map(letter => `\\u{${letter.codePointAt(0)!.toString(16)}}`).join('')}]+`
  // Chinese and Japanese put no space after a comma, so theirs is part of the gap. A list, with spaces, keeps a label for each entry.
  return text.replace(new RegExp(`${ARABIC_PHRASE}|${word}(?:(?: |\\p{Po}+)${word})*`, 'gu'), (gap, at: number) => {
    if (lackingLetters(gap, letters).length === 0) return gap
    const label = SCRIPT_LABELS.find(([script]) => script.test(gap))?.[1] ?? 'symbol'
    // The rest of a word that was only partly replaced must not run into the label.
    const before = /[\p{L}\p{N}]$/u.test(text.slice(0, at)) ? ' ' : ''
    const after = /^[\p{L}\p{N}]/u.test(text.slice(at + gap.length)) ? ' ' : ''
    return `${before}[${label}]${after}`
  })
}

/**
 * Whether a paragraph reads from right to left. Its first letter decides, as
 * in HTML's `dir="auto"`, but the company's name is passed over: the report's
 * English sentences often begin with it.
 */
export function readsRightToLeft(text: string, companyName: string): boolean {
  const first = text.replaceAll(companyName, '').match(/\p{L}/u) ?? text.match(/\p{L}/u)
  return first !== null && ['R', 'AL'].includes(bidi.getBidiCharTypeName(first[0]))
}

interface Stretch { text: string; direction: 'ltr' | 'rtl' }

/** A line cut into words, and those into stretches of one direction, in the order they stand on the page from left to right. */
function stretchesOf(line: string, font: Font): Stretch[] {
  const rightToLeft = line.startsWith(RIGHT_TO_LEFT)
  const text = rightToLeft ? line.slice(RIGHT_TO_LEFT.length) : line
  const embedding = bidi.getEmbeddingLevels(text, rightToLeft ? 'rtl' : 'ltr')
  const stretches: Stretch[] = []
  let previous = Number.NaN
  for (const index of bidi.getReorderedIndices(text, embedding)) {
    // Passing over the non-joiner leaves a hole in the order, so the letters around it land in separate stretches.
    if (text[index] === NON_JOINER) continue
    const direction = embedding.levels[index]! % 2 === 1 ? 'rtl' : 'ltr'
    // A bracket opens towards the text, so it turns around with it. Few typefaces have every mirror image.
    const mirrored = direction === 'rtl' ? bidi.getMirroredCharacter(text[index]!) : null
    const letter = mirrored !== null && font.hasGlyphForCodePoint(mirrored.codePointAt(0)!) ? mirrored : text[index]!
    const last = stretches.at(-1)
    const sameWord = letter !== ' ' && last?.text !== ' ' && index === previous + (direction === 'rtl' ? -1 : 1)
    if (last?.direction === direction && sameWord) {
      // On the page a right-to-left stretch starts with its last letter. fontkit wants it as it is read.
      last.text = direction === 'rtl' ? letter + last.text : last.text + letter
    } else {
      stretches.push({ text: letter, direction })
    }
    previous = index
  }
  return stretches
}

/** fontkit also takes a script, a language and a direction here. Its type declaration leaves them out. */
type Layout = (text: string, features: [], script: 'latn' | 'arab' | undefined, language: undefined, direction: Stretch['direction']) => ReturnType<Font['layout']>

/**
 * fontkit for pdf-lib, with right-to-left text in its place. pdf-lib measures
 * and draws whatever glyphs `layout` returns, from left to right. fontkit joins
 * the letters but gives the whole line one direction, which would print an
 * English sentence around an Arabic name backwards.
 */
export const bidiFontkit = {
  create(file: Uint8Array): Font {
    const font = fontkit.create(file)
    const layout = font.layout.bind(font) as Layout
    // Each word is shaped once. pdf-lib asks for a line again each time a word is added to it, which is slow.
    const shaped = new Map<string, ReturnType<Font['layout']>['glyphs']>()
    const glyphsOf = ({ text, direction }: Stretch) => {
      const key = `${direction} ${text}`
      // Only the right-to-left scripts need their own rules. fontkit's rules for Berber crash, so the rest goes in as Latin.
      // It goes by the first letter, which would leave Arabic after a Hebrew letter unjoined.
      const script = direction === 'ltr' ? 'latn' : /\p{sc=Arab}/u.test(text) ? 'arab' : undefined
      const glyphs = shaped.get(key) ?? layout(text, [], script, undefined, direction).glyphs
      shaped.set(key, glyphs)
      return glyphs
    }
    font.layout = line => ({ glyphs: stretchesOf(line, font).flatMap(glyphsOf) }) as ReturnType<Font['layout']>
    return font
  },
}
