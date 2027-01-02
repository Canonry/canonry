/**
 * EXACT BRAND IDENTITY MATCHING.
 *
 * An approved alias matches as one or more COMPLETE adjacent words, so
 * presentation variants (`Vexlo IQ`, `Vexlo-IQ`, `VexloIQ`) all match while
 * spelling guesses never do: `acme` does not match `acmeology`, and `prime`
 * does not match `price`. Similarity is not identity, so nothing here uses
 * edit distance or substrings.
 *
 * A RAISED MARK AFTER A WORD IS A WORD OF ITS OWN. Compatibility
 * normalization writes `™` as `TM` and `¹` as `1` on the line, glued to the
 * word before them, so `UPS™` read as the one word `upstm`, `Kia¹` as
 * `kia1`, and neither named its brand. A run of raised characters
 * (trademark and service mark signs, superscript digits and letters) that
 * ends a word is read as a word of its own (`compatibilityForm`), so both
 * name their brand. That word belongs to the word before it: a name can end
 * on it or run through it but never begins on it, so `Keeper¹ password`
 * does not name `1Password`. Nothing is dropped: a name written with its
 * mark (`Steady™`, a product named with an everyday word) still needs the
 * mark, and `Vexlo²` still matches `Vexlo2`. A run inside a word
 * (`Hab²itat`) stays part of that word.
 *
 * A FIXED LOCALE, deliberately. `undefined` resolves to whatever the host is
 * set to, which makes a KPI depend on the machine that computed it: the same
 * answer could segment one way on a laptop and another inside a container.
 * Nothing about this matching repays that risk.
 */
const WORD_SEGMENTER = new Intl.Segmenter('en', { granularity: 'word' })

/** Everything that is not a letter or a digit, i.e. whatever separates words. */
const NON_WORD = /[^\p{L}\p{N}]+/gu
const WORD_RUNS = /[\p{L}\p{N}]+/gu

/**
 * The alphabets that write an accent OVER a base letter which stands on its own.
 * Folding is decided by this base, never by the mark, because "is this mark an
 * accent" has no script-independent answer: `Script=Inherited` contains the
 * Japanese dakuten and the Arabic hamza, and stripping those turns `が` into
 * `か` and `أ` into `ا`, which are different letters, not styled ones.
 */
const ACCENT_BEARING_SCRIPT = /[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}]/u

/**
 * Cheap reject. Accents live above U+007F, so pure ASCII can skip the fold
 * entirely, and this runs over every answer text of every project.
 */
const NON_ASCII = /\P{ASCII}/u

/**
 * Drop accents from Latin, Greek and Cyrillic letters, leaving every other
 * script exactly as written.
 *
 * Per character, so the decision is made against the letter UNDER the mark. A
 * blanket "delete all combining marks" cannot work: the same Unicode category
 * holds the acute on `É`, the dakuten that separates `が` from `か`, and the
 * hamza that separates `أ` from `ا`. Only the first is decoration.
 *
 * Recomposing is what keeps a key's LENGTH stable, which matters because the
 * alias floors are counted in characters: NFKD alone explodes Hangul syllables
 * into jamo and turns a 2-character brand into a 6-character one, sneaking it
 * past a floor meant to reject it.
 */
function foldAccents(value: string): string {
  if (!NON_ASCII.test(value)) return value
  // Leave ASCII spans intact. A single curly quote in a long answer should
  // not require rebuilding the rest of the prose one character at a time.
  return value.replace(/\P{ASCII}/gu, character => {
    const decomposed = character.normalize('NFD')
    const base = decomposed[0]!
    return decomposed.length > 1 && ACCENT_BEARING_SCRIPT.test(base) ? base : character
  })
}

/** Raised characters NFKC writes as letters and digits (`™` as `TM`, `²` as `2`, `ᴾ` as `P`). */
const RAISED_LETTERS = String.raw`\u00B2\u00B3\u00B9\u02B0-\u02B8\u02E0-\u02E4\u1D2C-\u1D2E\u1D30-\u1D3A\u1D3C-\u1D4D\u1D4F-\u1D61\u1D9B-\u1DBF\u2070\u2071\u2074-\u2079\u207F\u2120\u2122\u2C7D\uA770\uA7F1-\uA7F4\uA7F8\uA7F9\uAB5C-\uAB5F\uAB69\u{10781}-\u{10785}\u{10787}-\u{107B0}\u{107B2}-\u{107BA}\u{1F16A}-\u{1F16C}`

/** Raised characters NFKC writes as signs and brackets: `⁺ ⁻ ⁼ ⁽ ⁾`. */
const RAISED_SIGNS = String.raw`\u207A-\u207E`

/**
 * The raised characters NFKC writes on the line: the trademark and service
 * mark signs (`™`, `℠`, and the raised MC, MD and MR signs) and superscript
 * digits, signs and Latin letters (`¹`, `²`, `⁺`, `ⁿ`, `ᴾ`). That is every
 * superscript compatibility form in Unicode 17 except the ordinal
 * indicators `ª` and `º`, which belong to their number (`1º`, `Nº5`), and
 * the raised marks other scripts spell their words with (Georgian,
 * Tifinagh, Cyrillic, and the CJK annotation marks). Subscripts (`H₂O`,
 * `CO₂`) are not raised marks after a name; they stay as NFKC writes them.
 */
const RAISED = `${RAISED_LETTERS}${RAISED_SIGNS}`

/** A whole run of raised characters, with the marks written on them (`™️`). */
const RAISED_RUN = new RegExp(`[${RAISED}][${RAISED}\\p{M}]*`, 'gu')

/**
 * Each word of a raised run: a raised letter or digit, with the raised
 * letters, digits and marks after it (`¹` in `⁽¹⁾`, `™️¹` in `™️¹`). A
 * whole word per match reads a run once; looking back over the marks before
 * each character read a run with many marks once per mark.
 */
const RAISED_RUN_WORD = new RegExp(`[${RAISED_LETTERS}][${RAISED_LETTERS}\\p{M}]*`, 'gu')

/** Whether the text just before `lastIndex` is a letter or digit (with its marks). */
const AFTER_LETTER_OR_DIGIT = /(?<=[\p{L}\p{N}]\p{M}*)/uy

/** Whether a letter or digit begins the text. */
const STARTS_WITH_LETTER_OR_DIGIT = /^[\p{L}\p{N}]/u

/** Whether the text just before `lastIndex` is a digit (with its marks). */
const AFTER_DIGIT = /(?<=\p{N}\p{M}*)/uy

/** Whether a lowercase letter begins the text. */
const STARTS_WITH_LOWERCASE = /^\p{Ll}/u

/** Whether the text is only combining marks, or empty. */
const MARKS_ONLY = /^\p{M}*$/u

/**
 * Set before each word a raised run writes after a word
 * (`compatibilityForm`), so it stands apart and `wordListOfNormalized` knows
 * it as raised. U+FDD0 is a noncharacter, which no text means to hold. The
 * segmenter breaks words at it; NFKC, the accent fold and case mapping keep
 * it; and case mapping reads it as the end of a word, as it reads the end of
 * a word lowercased on its own, so the readers that lowercase the whole text
 * and the one that lowercases word by word see the same end there. Each
 * writes a sigma before a raised letter as the glued form has it
 * (`SIGMA_BEFORE_RAISED_LETTER`), the word-by-word one looking no further
 * than the raised word itself (`lowercaseBeforeRaisedWord`).
 */
const RAISED_WORD = '\uFDD0'

/** Written for a U+FDD0 the text holds itself (the same breaks and case), so only `compatibilityForm` marks a raised word. */
const NOT_RAISED_WORD = '\uFDD1'

/**
 * A capital sigma that a letter with case follows, past `RAISED_WORD` and
 * every character case mapping passes over, as case mapping looks past them:
 * one it passes over is never that letter, even one with case (`ˀ`).
 * Case mapping reads `RAISED_WORD` as the end of a word, so before a raised
 * letter the sigma would lowercase to the final `ς`, where NFKC alone
 * writes the two glued (`ΟΔΟΣ™` is `ΟΔΟΣTM`) and lowercases it `σ`. Written
 * `σ` first, it lowercases as the glued form does, so `ΟΔΟΣ™` keys as
 * `ΟΔΟΣTM`; a sigma a letter follows directly is `σ` either way. Before a
 * raised digit it still ends the word (`ΟΔΟΣ²` and `ΟΔΟΣ2` both end in
 * `ς`). The cost: `ΟΔΟΣ` alone is not found in `ΟΔΟΣ™`, as it is not in
 * `ΟΔΟΣTM`.
 */
const SIGMA_BEFORE_RAISED_LETTER = new RegExp(`Σ(?=[\\p{Case_Ignorable}${RAISED_WORD}]*(?!\\p{Case_Ignorable})\\p{Cased})`, 'gu')

/** A `compatibilityForm`, folded or not, with each sigma `SIGMA_BEFORE_RAISED_LETTER` finds written `σ`, ready to lowercase; a form with no raised word as it is. */
function sigmaBeforeRaisedLetters(form: string): string {
  return form.includes(RAISED_WORD) ? form.replace(SIGMA_BEFORE_RAISED_LETTER, 'σ') : form
}

/**
 * `word` lowercased as the whole text lowercases it when the raised word
 * `next` is set against it, after `marks`, the combining marks between:
 * `ΟΔΟΣ` before `TM` is `οδοσ`, as `ΟΔΟΣTM` is `οδοσtm`, while a spacing
 * mark between ends the word in `ς`, as it does there. It sees no text
 * after `next`, so where case mapping passes over all of `next` (`ː`,
 * which NFKC writes for `𐞁`), the word can end in `ς` where the whole text
 * has `σ`. Writing a sigma `σ` keeps every length, so the word is the first
 * `word.length` characters.
 */
function lowercaseBeforeRaisedWord(word: string, marks: string, next: string): string {
  return sigmaBeforeRaisedLetters(word + marks + RAISED_WORD + next).slice(0, word.length).toLocaleLowerCase('en')
}

/**
 * A cheap first look, over UTF-16 code units: true for every text holding a
 * raised character or U+FDD0, and for some that hold neither (an emoji
 * shares the first half of `🅪`'s pair). It runs over every answer, and one
 * short class reads a text several times faster than the exact pattern,
 * which needs Unicode mode.
 */
const MAY_HOLD_RAISED = /[\u00B2\u00B3\u00B9\u02B0-\u02E4\u1D2C-\u1DBF\u2070-\u207F\u2120\u2122\u2C7D\uA770-\uAB69\uD801\uD83C\uFDD0]/

/**
 * Whether the word a raised run writes runs on into the character after it,
 * as NFKC writes both and the segmenter reads them. `Hab²itat` and
 * `MᶜDonald` run on, so each stays one word. `Sony™の` does not: the
 * segmenter ends a word in Latin letters before kana, so `TM` ends there
 * too. A space, punctuation or the end of the text never runs on.
 */
function runsOnAfter(text: string, written: string, end: number): boolean {
  const next = text.codePointAt(end)
  if (next === undefined) return false
  const after = String.fromCodePoint(next).normalize('NFKC')
  if (!STARTS_WITH_LETTER_OR_DIGIT.test(after)) return false
  return WORD_SEGMENTER.segment(written + after).containing(written.length)!.index < written.length
}

/**
 * Whether a raised run written after a number is the number's suffix, which
 * NFKC writes in lowercase letters (`100ᵗʰ` is `100th`, `1ˢᵗ` is `1st`,
 * `1ᵉʳ` is `1er`). A sign or a raised digit after a number is not
 * (`WD-40™`, `1998¹`).
 */
function isNumberSuffix(text: string, written: string, at: number): boolean {
  if (!STARTS_WITH_LOWERCASE.test(written)) return false
  AFTER_DIGIT.lastIndex = at
  return AFTER_DIGIT.test(text)
}

/**
 * NFKC, with `RAISED_WORD` before each word of a raised run that follows a
 * letter or digit and does not run on into the text after it (`UPS™`,
 * `Kia¹`, `Tesla™️`, `UPS™'s`, `Sony™の`, both words of `Acme™⁽¹⁾`). NFKC
 * alone writes the run on the line, glued to the word before it (`UPS™` is
 * `UPSTM`). Set apart, the run is a word of its own and the name before it
 * is whole. Every letter and digit stays where it was, so a name's key
 * keeps its letters (`brandKeyFromText` joins the words): `Steady™` is
 * still `steadytm`, and `Vexlo²` is still `vexlo2`. A run that runs on is
 * inside a word (`Hab²itat`, `MᶜDonald`, `[pʰæt]`), a number's raised
 * suffix belongs to the number (`100ᵗʰ`, `1ˢᵗ`), and a run after anything
 * else (a space, `_`, punctuation) is already apart from the word before
 * it; all stay as NFKC writes them.
 */
function compatibilityForm(value: string): string {
  if (!MAY_HOLD_RAISED.test(value)) return value.normalize('NFKC')
  const text = value.replaceAll(RAISED_WORD, NOT_RAISED_WORD)
  const apart = text.replace(RAISED_RUN, (run: string, at: number) => {
    AFTER_LETTER_OR_DIGIT.lastIndex = at
    if (!AFTER_LETTER_OR_DIGIT.test(text)) return run
    const written = run.normalize('NFKC')
    if (runsOnAfter(text, written, at + run.length) || isNumberSuffix(text, written, at)) return run
    return run.replace(RAISED_RUN_WORD, `${RAISED_WORD}$&`)
  })
  return apart.normalize('NFKC')
}

/**
 * Fold presentation variants without changing spelling.
 *
 * ACCENTS ARE A PRESENTATION VARIANT, in the same family as `Vexlo-IQ` vs
 * `VexloIQ`. A brand written `Solême` or `Élvane` on its own site is written
 * `Soleme` and `Elvane` by half the prose that mentions it, and the alias
 * derived from its domain has no accents at all, so without folding an accented
 * brand is invisible to every mention metric. Measured on a real run: a
 * competitor named in two answers scored zero, and another was undercounted.
 *
 * NFKC first so a decomposed input is composed before the fold sees it, and the
 * fold itself recomposes nothing it did not decompose. The cost, accepted: a
 * Latin brand distinguished from an ordinary word ONLY by its accents now
 * matches that word. Complete-adjacent-word matching is untouched, so this
 * widens what counts as the same SPELLING, never what counts as a similar one.
 */
function normalizeForMatch(value: string): string {
  return sigmaBeforeRaisedLetters(foldAccents(compatibilityForm(value))).toLocaleLowerCase('en')
}

/** A text's words for brand matching, and which of them a raised mark wrote. */
export interface BrandWordList {
  readonly words: readonly string[]
  /**
   * Indexes of the words a raised mark wrote (`tm` in `UPS™`). Such a word
   * belongs to the word before it: a match can end on it or run through it
   * but never begins on it (`Keeper¹ password` is not `1Password`).
   */
  readonly raised: ReadonlySet<number>
}

const NO_RAISED_WORDS: ReadonlySet<number> = new Set()

/** The word tokens of an already-normalized string, with the raised ones. */
function wordListOfNormalized(normalized: string): { words: string[]; raised: ReadonlySet<number> } {
  const words: string[] = []
  let raised: Set<number> | undefined
  for (const segment of WORD_SEGMENTER.segment(normalized)) {
    if (!segment.isWordLike) continue
    const first = words.length
    for (const word of segment.segment.match(WORD_RUNS) ?? []) words.push(word)
    if (words.length > first && segment.index > 0 && normalized[segment.index - 1] === RAISED_WORD) {
      (raised ??= new Set()).add(first)
    }
  }
  return { words, raised: raised ?? NO_RAISED_WORDS }
}

/**
 * A text's runs of letters and digits as Advanced Measurement reads a
 * Property name (`measurementNameWords`): NFKC with each raised word set
 * apart, exactly as brand matching sets it (`compatibilityForm`), then
 * lowercased, with no accent fold and no word segmenter. `raised` holds
 * the runs a raised mark wrote (`tm` in `Acme™`); a match never begins on
 * one. `joined` holds those of them NFKC alone writes glued to the run
 * before (`tm` in `Acme™`, not `1` in `Acme⁽¹⁾`, which a bracket keeps
 * apart).
 */
export function compatibilityWordRuns(value: string): { words: string[]; raised: ReadonlySet<number>; joined: ReadonlySet<number> } {
  // Unicode's default lowercasing is locale-independent and matches the en
  // mapping brand matching uses; avoid invoking locale resolution per answer.
  const form = compatibilityForm(value)
  if (!form.includes(RAISED_WORD)) return { words: form.toLowerCase().match(WORD_RUNS) ?? [], raised: NO_RAISED_WORDS, joined: NO_RAISED_WORDS }
  const lower = form.replace(SIGMA_BEFORE_RAISED_LETTER, 'σ').toLowerCase()
  const words: string[] = []
  const raised = new Set<number>()
  const joined = new Set<number>()
  let previousEnd = -1
  for (const match of lower.matchAll(WORD_RUNS)) {
    if (lower[match.index - 1] === RAISED_WORD) {
      raised.add(words.length)
      if (previousEnd === match.index - 1) joined.add(words.length)
    }
    words.push(match[0])
    previousEnd = match.index + match[0].length
  }
  return { words, raised, joined }
}

/**
 * Unicode-aware word tokens for brand identity matching. Compatibility
 * normalization folds presentation variants without changing spelling.
 */
export function brandWords(value: string): string[] {
  return wordListOfNormalized(normalizeForMatch(value)).words
}

/**
 * `brandWords`, with the words raised marks wrote. A walk over the words
 * that compares their joins with alias keys must skip a raised word as a
 * start, exactly as the walks here do.
 */
export function brandWordList(value: string): BrandWordList {
  return wordListOfNormalized(normalizeForMatch(value))
}

/**
 * Compact key used to compare an approved brand name across punctuation,
 * spacing, and casing variants.
 */
export function brandKeyFromText(value: string): string {
  return brandWords(value).join('')
}

/** Letter and digit floors count Unicode code points in the normalized key. */
export function brandKeyLength(key: string): number {
  return [...key].length
}

/** Whether a raised run holds a letter: it writes a word (`ᵖʳᵒ`) or a number's suffix (`ˢᵗ`), not a footnote or a mark. */
const HOLDS_LETTER = /\p{L}/u

/** A raised run that spells the trademark or service mark in raised letters (`ᵀᴹ`, `ˢᴹ`), once NFKC writes it on the line. */
const SPELLS_A_MARK = /^(?:tm|sm)$/iu

/**
 * `name` without the footnote or mark that ends it and any space before it:
 * a raised run of digits, signs, the trademark and service mark signs, or
 * either mark spelled in raised letters (`Shipwell¹`, `Loadfox ²` and
 * `Loadfoxᵀᴹ` are `Shipwell`, `Loadfox` and `Loadfox`). `name` itself when
 * no such run ends it, when the run is all of it, or when the run holds
 * other letters, so `Loadfoxᵖʳᵒ` and `Harbor 21ˢᵗ` stay as written, as
 * `Loadfox Pro` and `Harbor 21st` would.
 */
export function withoutTrailingRaisedRun(name: string): string {
  let last: RegExpExecArray | undefined
  for (const match of name.matchAll(RAISED_RUN)) last = match
  if (!last || last.index + last[0].length !== name.length) return name
  if (HOLDS_LETTER.test(last[0]) && !SPELLS_A_MARK.test(last[0].normalize('NFKC'))) return name
  return name.slice(0, last.index).trimEnd() || name
}

/** Approved aliases compiled once, so one list can be reused across many texts. */
export interface BrandAliasMatcher {
  readonly keys: ReadonlySet<string>
  /** Nothing longer than this can match, so the inner scan stops there. */
  readonly longest: number
}

/**
 * One answer's normalized representation, reusable across brand matchers.
 *
 * Competitor reporting checks the same answer against several independently
 * compiled identities. Keep the normalization and word walk with the answer,
 * while each matcher retains its own exact alias set.
 */
export interface PreparedBrandMatchText {
  readonly normalized: string
  readonly stripped: string
}

const wordsByPreparedText = new WeakMap<PreparedBrandMatchText, BrandWordList>()

/** Normalize an answer once before checking it against several matchers. */
export function prepareBrandMatchText(text: string | null | undefined): PreparedBrandMatchText | null {
  if (!text) return null
  const normalized = normalizeForMatch(text)
  return { normalized, stripped: normalized.replace(NON_WORD, '') }
}

function wordsOfPreparedText(prepared: PreparedBrandMatchText): BrandWordList {
  const cached = wordsByPreparedText.get(prepared)
  if (cached) return cached
  const list = wordListOfNormalized(prepared.normalized)
  wordsByPreparedText.set(prepared, list)
  return list
}

/**
 * Compile approved aliases into a reusable matcher.
 *
 * Exposed rather than hidden because the shape of the work is one alias list
 * against thousands of texts: a caller classifying a whole property's answers
 * should build this once, not once per answer.
 */
export function compileBrandAliases(aliases: readonly string[]): BrandAliasMatcher {
  const keys = new Set<string>()
  let longest = 0
  for (const alias of aliases) {
    if (!alias) continue
    const key = brandKeyFromText(alias)
    if (!key) continue
    keys.add(key)
    if (key.length > longest) longest = key.length
  }
  return { keys, longest }
}

/**
 * Does any compiled alias appear in the text as complete adjacent words?
 *
 * ONE segmentation for the whole alias set. Asking each alias separately
 * re-segmented the entire text every time, so cost grew with the alias count:
 * measured on a real corpus, the marginal cost of an eighth alias was 604ms
 * against 580ms for a single full segmentation. Since the point of approving
 * aliases is that clients accumulate them, the cost grew exactly where the
 * design says it must not.
 *
 * THE CHEAP REJECT comes first. `wordCharsOnly` is every letter and digit in
 * order with everything else dropped. A match needs adjacent words whose
 * concatenation equals an alias key, and adjacent words are separated in the
 * source by non-word characters only, so a matching alias MUST appear there as
 * a contiguous substring. The converse does not hold (it also "finds" `acme`
 * inside `acmeology`), which is precisely why it only ever rejects. It pays
 * because most answers mention nothing: one regex pass against a full Unicode
 * walk.
 */
export function matcherMatchesText(
  matcher: BrandAliasMatcher,
  text: string | PreparedBrandMatchText | null | undefined,
): boolean {
  if (!text || matcher.keys.size === 0) return false
  const prepared = typeof text === 'string' ? prepareBrandMatchText(text) : text
  if (!prepared) return false

  let possible = false
  for (const key of matcher.keys) {
    if (prepared.stripped.includes(key)) {
      possible = true
      break
    }
  }
  if (!possible) return false

  const { words, raised } = wordsOfPreparedText(prepared)
  for (let start = 0; start < words.length; start++) {
    if (raised.has(start)) continue
    let candidate = ''
    for (let end = start; end < words.length; end++) {
      candidate += words[end]
      if (matcher.keys.has(candidate)) return true
      if (candidate.length >= matcher.longest) break
    }
  }
  return false
}

/**
 * WHICH aliases matched, from a single pass.
 *
 * Same walk as {@link matcherMatchesText}, collecting instead of returning at
 * the first hit. The caller that needs to report which identity it saw would
 * otherwise ask once per term and pay a full segmentation for each.
 */
export function matchedAliasKeys(
  matcher: BrandAliasMatcher,
  text: string | PreparedBrandMatchText | null | undefined,
): Set<string> {
  const found = new Set<string>()
  if (!text || matcher.keys.size === 0) return found
  const prepared = typeof text === 'string' ? prepareBrandMatchText(text) : text
  if (!prepared) return found
  const reachable = [...matcher.keys].filter(key => prepared.stripped.includes(key))
  if (reachable.length === 0) return found

  const { words, raised } = wordsOfPreparedText(prepared)
  for (let start = 0; start < words.length; start++) {
    if (raised.has(start)) continue
    let candidate = ''
    for (let end = start; end < words.length; end++) {
      candidate += words[end]
      if (matcher.keys.has(candidate)) found.add(candidate)
      if (candidate.length >= matcher.longest) break
    }
    if (found.size === matcher.keys.size) break
  }
  return found
}

/**
 * Does the text write one of the aliases word for word, as given?
 *
 * Case, accents and punctuation may differ, the word breaks may not: `Vexlo-IQ`
 * and `Vexlo IQ™` write `Vexlo IQ`, and `VexloIQ` does not. Stricter than
 * {@link matcherMatchesText}, for judging a reader that knows only the
 * spellings it was given: the sentiment evaluator can miss a name spaced
 * another way, never one written exactly as it was told.
 */
export function textWritesAnyBrandAlias(
  text: string | null | undefined,
  aliases: readonly string[],
): boolean {
  const prepared = prepareBrandMatchText(text)
  if (!prepared) return false
  const reachable = aliases.map(brandWords).filter(words => words.length > 0 && prepared.stripped.includes(words.join('')))
  if (reachable.length === 0) return false
  const { words, raised } = wordsOfPreparedText(prepared)
  return reachable.some(alias => words.some((_, start) => !raised.has(start) && alias.every((word, offset) => words[start + offset] === word)))
}

/**
 * An apostrophe the word segmenter keeps inside one word: straight, and the
 * curly right and left single quotes (`Joe's`, `Joe’s`, `don't`).
 */
const INNER_APOSTROPHE = /^['‘’]$/

const NO_MARKS_BEFORE: ReadonlyMap<number, string> = new Map()

/**
 * The word runs of an already-normalized string (exactly
 * `wordListOfNormalized`'s runs and raised words, so matching sees the same
 * words), each with what joins it to the run before it inside one written
 * word, or null: the apostrophe of `Joe's` (the runs `Joe` and `s`, the
 * second joined by `'`), or nothing for a raised word set right against the
 * word before it, so `Steady™` is written `SteadyTM`, as NFKC writes it.
 * `marksBefore` holds, for each raised word set against the word before
 * it, the combining marks between them, usually none.
 */
function wordRunsWithJoiners(normalized: string): {
  runs: string[]
  joiners: (string | null)[]
  marksBefore: ReadonlyMap<number, string>
  raised: ReadonlySet<number>
} {
  const runs: string[] = []
  const joiners: (string | null)[] = []
  let marksBefore: Map<number, string> | undefined
  let raised: Set<number> | undefined
  let lastRunEnd = -1
  for (const segment of WORD_SEGMENTER.segment(normalized)) {
    if (!segment.isWordLike) continue
    const afterRaisedMark = segment.index > 0 && normalized[segment.index - 1] === RAISED_WORD
    const gap = afterRaisedMark && lastRunEnd !== -1 ? normalized.slice(lastRunEnd, segment.index - 1) : null
    // For a raised word set right against the word before it, the combining marks between, usually none.
    const marksAgainst = gap !== null && MARKS_ONLY.test(gap) ? gap : null
    let previousEnd = -1
    for (const match of segment.segment.matchAll(WORD_RUNS)) {
      const opensRaised = previousEnd === -1 && afterRaisedMark
      if (opensRaised) (raised ??= new Set()).add(runs.length)
      if (opensRaised && marksAgainst !== null) (marksBefore ??= new Map()).set(runs.length, marksAgainst)
      const between = previousEnd === -1 ? '' : segment.segment.slice(previousEnd, match.index)
      joiners.push(opensRaised && marksAgainst !== null ? '' : previousEnd !== -1 && INNER_APOSTROPHE.test(between) ? between : null)
      runs.push(match[0])
      previousEnd = match.index + match[0].length
    }
    if (previousEnd !== -1) lastRunEnd = segment.index + previousEnd
  }
  return { runs, joiners, marksBefore: marksBefore ?? NO_MARKS_BEFORE, raised: raised ?? NO_RAISED_WORDS }
}

/**
 * Every occurrence of each matched alias, with its words AS WRITTEN (case
 * kept). The same walk as {@link matchedAliasKeys}, over the text's words
 * before lowercasing, for a reader that judges how a match is written (a
 * capitalized name or a lowercase phrase). Whether an alias matched is still
 * {@link matchedAliasKeys}'s answer; this only describes the matches.
 *
 * A possessive or contraction clitic stays part of the word it is written
 * on: `Joe's Spokes` is the words `Joe's` and `Spokes`, never `Joe`, `s` and
 * `Spokes`, so a reader judging capitalization never mistakes the clitic for
 * a lowercase word. A raised mark stays on its word the same way
 * (`Vexloᵖʳᵒ` is the one word `Vexlopro`).
 */
export function aliasOccurrencesAsWritten(
  matcher: BrandAliasMatcher,
  text: string | null | undefined,
): Map<string, string[][]> {
  const found = new Map<string, string[][]>()
  if (!text || matcher.keys.size === 0) return found
  const { runs, joiners, marksBefore, raised } = wordRunsWithJoiners(foldAccents(compatibilityForm(text)))
  const lower = runs.map((word, at) => {
    const marks = marksBefore.get(at + 1)
    return marks === undefined ? word.toLocaleLowerCase('en') : lowercaseBeforeRaisedWord(word, marks, runs[at + 1]!)
  })
  const writtenWords = (start: number, end: number): string[] => {
    const words: string[] = []
    for (let at = start; at <= end; at++) {
      const joiner = joiners[at]
      if (at > start && typeof joiner === 'string') words[words.length - 1] += joiner + runs[at]!
      else words.push(runs[at]!)
    }
    return words
  }
  for (let start = 0; start < lower.length; start++) {
    if (raised.has(start)) continue
    let candidate = ''
    for (let end = start; end < lower.length; end++) {
      candidate += lower[end]
      if (matcher.keys.has(candidate)) {
        const occurrences = found.get(candidate) ?? []
        occurrences.push(writtenWords(start, end))
        found.set(candidate, occurrences)
      }
      if (candidate.length >= matcher.longest) break
    }
  }
  return found
}

/**
 * Match an approved brand alias as one or more complete adjacent words.
 *
 * This tolerates presentation-only variants (`Vexlo IQ`, `Vexlo-IQ`,
 * `VexloIQ`) but never edit-distance or substring guesses (`prime` does not
 * match `price`, and `acme` does not match `acmeology`).
 */
export function textContainsBrandAlias(
  text: string | null | undefined,
  alias: string | null | undefined,
): boolean {
  if (!alias) return false
  return matcherMatchesText(compileBrandAliases([alias]), text)
}

/** Match any operator-approved or domain-derived alias in prose. */
export function textContainsAnyBrandAlias(
  text: string | null | undefined,
  aliases: readonly string[],
): boolean {
  return matcherMatchesText(compileBrandAliases(aliases), text)
}
