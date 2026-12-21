import { MIN_DOMAIN_BRAND_KEY_LENGTH, usableBrandAliases } from './answer-visibility.js'
import { brandKeyFromText, compatibilityWordRuns, compileBrandAliases, matcherMatchesText } from './brand-matching.js'
import { escapeRegExp } from './regexp.js'

/**
 * A Property name as Advanced Measurement reads it: NFKC, lowercased, split into
 * runs of letters and digits, with a raised mark after a word set apart as a
 * word of its own (`Harbor Point™` is `harbor`, `point`, `tm`), as competitor
 * names are read. The report's mention matcher and the publish check on
 * qualified names both tokenize through this, so an editor that warns about a
 * name and the engine that matches it cannot disagree about its words.
 */
export function measurementNameWords(value: string): string[] {
  return compatibilityWordRuns(value).words
}

/**
 * A Property name or an answer as `readMeasurementName` reads it: its words
 * (`measurementNameWords`), the ones a raised mark wrote (`raised`: `tm` in
 * `Harbor Point™`), where no name begins, and those of them written right
 * against the word before (`joined`: `tm` in `Harbor Point™`, not `1` in
 * `Harbor Point⁽¹⁾`, which a bracket keeps apart).
 */
export interface MeasurementNameWordList {
  readonly words: readonly string[]
  readonly raised: ReadonlySet<number>
  readonly joined: ReadonlySet<number>
  /**
   * For each word, the index of the first raised word at or after it (past
   * every word when none follows), so a read sees in one look whether a
   * raised word is in its reach. Empty when no word is raised.
   */
  readonly nextRaised: Int32Array
}

const NO_RAISED_WORD = 0x7fffffff
const NO_RAISED_WORDS = new Int32Array(0)

/** `measurementNameWords`, with the words a raised mark wrote. */
export function measurementNameWordList(value: string): MeasurementNameWordList {
  const { words, raised, joined } = compatibilityWordRuns(value)
  if (raised.size === 0) return { words, raised, joined, nextRaised: NO_RAISED_WORDS }
  const nextRaised = new Int32Array(words.length)
  for (let index = words.length - 1, next = NO_RAISED_WORD; index >= 0; index--) {
    if (raised.has(index)) next = index
    nextRaised[index] = next
  }
  return { words, raised, joined, nextRaised }
}

/**
 * The exact token identity two Property names are compared by: NFKC's words,
 * a raised mark glued to the word it follows (`Studio³` keys as `Studio3`,
 * not as `Studio 3`), as names were always compared, so a plan that
 * published before still publishes.
 */
export function measurementNameKey(value: string): string {
  return (value.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).join('\u0000')
}

/**
 * Where `name` ends when it is read in `text` from word `start`: the index
 * after the last word of `text` it covers, and how many of its breaks it
 * reads another way than NFKC writes them, a raised word written against
 * its word on one side read as a break on the other (a matcher prefers the
 * name NFKC finds there, as names were always matched). Null when it is not
 * there.
 *
 * The letters must be the same. A raised word written against the word
 * before it reads either way, on either side: glued to that word, as NFKC
 * writes it, or as a word of its own, once rewritten. So `Studio³` reads as
 * `Studio3` and as `Studio 3`, and `Harbor Point™` as `Harbor PointTM` and
 * `Harbor Point TM`. Every other break must be a break on both sides:
 * `Studio 3` is not `Studio3`. A name never begins on a raised word
 * (`Bayside¹ Harbor` is not `1 Harbor`), and it ends where a word of the
 * text ends, so the raised words after it (`™` in `Harbor Point™`) are not
 * part of it.
 */
export function readMeasurementName(
  text: MeasurementNameWordList,
  start: number,
  name: MeasurementNameWordList,
): { end: number; rewritten: number } | null {
  const last = name.words.length - 1
  if (last < 0 || start >= text.words.length) return null
  // Before the first raised word on either side every break is a break on
  // both sides, so the walk below could only read the same words there. With
  // no raised word in reach that is the whole read: nearly every read, one
  // per candidate name, so a mark slows only the few reads that get as far.
  const textRaised = text.nextRaised.length === 0 ? NO_RAISED_WORD : text.nextRaised[start]!
  const nameRaised = name.nextRaised.length === 0 ? NO_RAISED_WORD : name.nextRaised[0]!
  if (textRaised === start) return null
  const same = Math.min(textRaised - start, nameRaised) - 1
  if (same > last) {
    if (start + last >= text.words.length) return null
    for (let index = 0; index <= last; index++) if (text.words[start + index] !== name.words[index]) return null
    return { end: start + last + 1, rewritten: 0 }
  }
  for (let index = 0; index < same; index++) if (text.words[start + index] !== name.words[index]) return null
  return readAcrossRaisedWords(text, start, name)
}

/** `readMeasurementName` where a raised word is in reach, from a start that is not one. */
function readAcrossRaisedWords(
  text: MeasurementNameWordList,
  start: number,
  name: MeasurementNameWordList,
): { end: number; rewritten: number } | null {
  const last = name.words.length - 1
  let t = start
  let n = 0
  let textAt = 0
  let nameAt = 0
  let rewritten = 0
  for (;;) {
    const textWord = text.words[t]!
    const nameWord = name.words[n]!
    const length = Math.min(textWord.length - textAt, nameWord.length - nameAt)
    for (let index = 0; index < length; index++) {
      if (textWord.charCodeAt(textAt + index) !== nameWord.charCodeAt(nameAt + index)) return null
    }
    textAt += length
    nameAt += length
    const textWordDone = textAt === textWord.length
    const nameWordDone = nameAt === nameWord.length
    if (nameWordDone && n === last) return textWordDone ? { end: t + 1, rewritten } : null
    if (textWordDone && t + 1 === text.words.length) return null
    if (textWordDone && nameWordDone) {
      // NFKC glues a raised word written against its word and keeps every
      // other break, so a break is read another way only when one side
      // writes such a word there and the other does not.
      if (text.joined.has(t + 1) !== name.joined.has(n + 1)) rewritten++
      t++
      n++
      textAt = 0
      nameAt = 0
    } else if (textWordDone) {
      // The text's word ends inside the name's: only a raised word written
      // against it continues it, glued as NFKC writes it.
      if (!text.joined.has(t + 1)) return null
      t++
      textAt = 0
    } else {
      if (!name.joined.has(n + 1)) return null
      n++
      nameAt = 0
    }
  }
}

/**
 * The keys a name read at word `start` begins under: the word, then the word
 * glued to each raised word written against it after it (`studio` and
 * `studio3` in `Studio³`). A name `readMeasurementName` reads at a text's word
 * shares one of its own keys at word 0 with one of the text's keys there, so
 * a matcher can index names by these keys and look each word of a text up by
 * its own.
 */
export function measurementNameStartKeys(list: MeasurementNameWordList, start: number): string[] {
  let key = list.words[start]
  if (key === undefined) return []
  const keys = [key]
  for (let next = start + 1; list.joined.has(next); next++) keys.push(key += list.words[next]!)
  return keys
}

/** Set before a raised word in `measurementNameText`: one written against the word before it, or one kept apart. No word holds either. */
const JOINED_BREAK = '\uFDD0'
const APART_BREAK = '\uFDD1'
const ANY_BREAK = `[ ${JOINED_BREAK}${APART_BREAK}]`

/**
 * A text's words joined for `measurementNamePattern`: a space before each
 * word, and instead U+FDD0 before a raised word written against the word
 * before it, or U+FDD1 before one kept apart.
 */
export function measurementNameText(list: MeasurementNameWordList): string {
  if (list.raised.size === 0) return list.words.join(' ')
  let text = list.words[0] ?? ''
  for (let index = 1; index < list.words.length; index++) {
    text += (list.joined.has(index) ? JOINED_BREAK : list.raised.has(index) ? APART_BREAK : ' ') + list.words[index]!
  }
  return text
}

/**
 * A pattern source that finds a name in a `measurementNameText` exactly where
 * `readMeasurementName` reads it, with the raised words right after it, so a
 * pattern built around a name (`which <name> do you mean`) reads the name as
 * the matcher does: `Which Loft² do you mean` asks about `Loft 2`, and
 * `Which studio do you mean` does not ask about `Studio³`. The caller puts it
 * after a space or the start of the text and before a space or the end.
 * Empty for a name with no words.
 */
export function measurementNamePattern(value: string): string {
  const name = measurementNameWordList(value)
  if (name.words.length === 0) return ''
  // A raised word written against a word can end it inside a name's word.
  const letters = (word: string) => Array.from(word, escapeRegExp).join(`${JOINED_BREAK}?`)
  let pattern = letters(name.words[0]!)
  for (let index = 1; index < name.words.length; index++) {
    pattern += (name.joined.has(index) ? `${ANY_BREAK}?` : ANY_BREAK) + letters(name.words[index]!)
  }
  // A word of the text holds no break, so the raised words after the name
  // are runs of anything else: a Unicode property class here would cost every
  // one of a portfolio's patterns far more to build.
  return `${pattern}(?:[${JOINED_BREAK}${APART_BREAK}][^ ${JOINED_BREAK}${APART_BREAK}]+)*`
}

/**
 * Where a `measurementNamePattern` match spanning `from` to `to` of a
 * `measurementNameText` begins, as a word index, and whether it reads
 * through a raised word of the text: one inside the name, or among the
 * marks after it.
 */
export function measurementNameTextMatch(text: string, from: number, to: number): { start: number; throughRaised: boolean } {
  let start = 0
  for (let at = 0; at < from; at++) {
    const code = text.charCodeAt(at)
    if (code === 0x20 || code === 0xfdd0 || code === 0xfdd1) start++
  }
  const span = text.slice(from, to)
  return { start, throughRaised: span.includes(JOINED_BREAK) || span.includes(APART_BREAK) }
}

/**
 * Whether a qualified name contains one of the Property's names as whole words
 * plus at least one more word. Publishing refuses a qualified name that does
 * not: it could never confirm a mention the plain name had not already found.
 * The name is read as the matcher reads it (`readMeasurementName`), so
 * `Studio³ Larkfield` holds `Studio3`, and the more word is a word outside it
 * that no raised mark wrote: `Elm Court™` adds nothing to `Elm Court`, nor
 * `Harbor Point TM` to `Harbor Point™`, while `Elm Court™ Larkfield` and
 * `Harbor Point² Larkfield` (for `Harbor Point 2`) do.
 */
export function qualifiedNameIncludesName(qualifiedName: string, names: readonly string[]): boolean {
  const qualified = measurementNameWordList(qualifiedName)
  const moreWordOutside = (start: number, end: number) =>
    qualified.words.some((_, index) => (index < start || index >= end) && !qualified.raised.has(index))
  return names.some(value => {
    const name = measurementNameWordList(value)
    return qualified.words.some((_, start) => {
      const read = readMeasurementName(qualified, start, name)
      return read !== null && moreWordOutside(start, read.end)
    })
  })
}

/**
 * The shortest Property name worth matching, in letters and digits. Sitemap
 * discovery applies the same floor before it seeds a page label as a name.
 */
export const MEASUREMENT_TARGET_NAME_MIN_KEY_LENGTH = MIN_DOMAIN_BRAND_KEY_LENGTH

export const MeasurementTargetNameIssueCodes = {
  /** Under the name floor: short tokens match unrelated words. */
  short: 'target-name-short',
  /** No project brand name in it: other places with the same name can match. */
  withoutBrand: 'target-name-without-brand',
  /** A qualified name with no stored name inside it; publishing refuses it. */
  qualifiedWithoutName: 'target-qualified-name-without-name',
} as const
export type MeasurementTargetNameIssueCode = typeof MeasurementTargetNameIssueCodes[keyof typeof MeasurementTargetNameIssueCodes]

export interface MeasurementTargetNameIssue {
  code: MeasurementTargetNameIssueCode
  /** `aliases` are a Property's names; `identityAliases` its qualified names. */
  field: 'aliases' | 'identityAliases'
  index: number
  value: string
}

/**
 * Advisory checks on the names an operator gives a Property. At most one issue
 * per entry, the most specific first. `brandNames` are the project's brand
 * names; with none usable, the brand check is skipped rather than flagging every
 * name. Nothing here blocks a save: the publish review owns refusals.
 */
export function measurementTargetNameIssues(input: {
  aliases: readonly string[]
  identityAliases?: readonly string[]
  brandNames: readonly string[]
}): MeasurementTargetNameIssue[] {
  const brands = usableBrandAliases(input.brandNames)
  const brandMatcher = brands.length > 0 ? compileBrandAliases(brands) : null
  const issues: MeasurementTargetNameIssue[] = []
  input.aliases.forEach((value, index) => {
    if (!value.trim()) return
    if (brandKeyFromText(value).length < MEASUREMENT_TARGET_NAME_MIN_KEY_LENGTH) {
      issues.push({ code: MeasurementTargetNameIssueCodes.short, field: 'aliases', index, value })
    } else if (brandMatcher !== null && !matcherMatchesText(brandMatcher, value)) {
      issues.push({ code: MeasurementTargetNameIssueCodes.withoutBrand, field: 'aliases', index, value })
    }
  })
  input.identityAliases?.forEach((value, index) => {
    if (!value.trim()) return
    if (!qualifiedNameIncludesName(value, input.aliases)) {
      issues.push({ code: MeasurementTargetNameIssueCodes.qualifiedWithoutName, field: 'identityAliases', index, value })
    }
  })
  return issues
}

/** One plain sentence per issue, shared by the draft API's warnings and the dashboard editor. */
export function measurementTargetNameIssueMessage(issue: MeasurementTargetNameIssue): string {
  switch (issue.code) {
    case MeasurementTargetNameIssueCodes.short:
      return `"${issue.value.trim()}" is too short to match safely. A name needs at least ${MEASUREMENT_TARGET_NAME_MIN_KEY_LENGTH} letters or numbers, or it can match unrelated words in an answer.`
    case MeasurementTargetNameIssueCodes.withoutBrand:
      return `"${issue.value.trim()}" does not include your brand name, so answers about other places with this name can count for this property.`
    case MeasurementTargetNameIssueCodes.qualifiedWithoutName:
      return `"${issue.value.trim()}" must include one of this property's names plus more words, such as a street or city. Publishing is refused until it does.`
  }
}
