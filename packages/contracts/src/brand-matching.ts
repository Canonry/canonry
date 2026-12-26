/**
 * EXACT BRAND IDENTITY MATCHING.
 *
 * An approved alias matches as one or more COMPLETE adjacent words, so
 * presentation variants (`Vexlo IQ`, `Vexlo-IQ`, `VexloIQ`) all match while
 * spelling guesses never do: `acme` does not match `acmeology`, and `prime`
 * does not match `price`. Similarity is not identity, so nothing here uses
 * edit distance or substrings.
 *
 * SHORT KEYS ARE SPELLED, NEVER ASSEMBLED. A key shorter than
 * `SHORT_KEY_LENGTH` (a 3-letter brand such as `QVX`) joins words only when
 * nothing but punctuation separates them (`AT&T`, `V.E.X.`, `Q-V-X`), and
 * never joins the digits of one number. Ordinary words that happen to spell it
 * are not the brand: `is a` is not ISA, `at T-Mobile` is not AT&T, `a PC` is
 * not APC, and neither `$1.23` nor `24/7` names 123 or 247. Longer keys join
 * across spaces as before (`Vexlo IQ`): a phrase that spells one by accident
 * is rare, and the spaced spelling is a real presentation variant.
 *
 * A SHORT KEY THAT ENDS A HYPHENATED WORD COUNTS ONLY IN CAPITALS. A hyphen
 * breaks words, so `follow-ups` holds the word `ups`: an everyday word, not
 * UPS. Written `follow-UPS`, it is the brand. Only the END needs capitals: a
 * short key standing alone, opening a hyphenated word (`UPS-branded`,
 * `ups-and-downs`) or inside one (`Hyundai-Kia-Genesis`, `pre-ups-era`)
 * matches in any case, as longer keys do anywhere. A hyphen is ONE `-` or `‐`
 * between two words. Markdown, an escape, quotes, a full stop or an invisible
 * character beside it change nothing (`Pick-**ups**` and `pick\-ups` are
 * `pick-ups`). A second hyphen, or anything else beside it, makes it a dash,
 * an arrow or a separator (`--`, `->`, `-—`, `|-|`), so the word after it
 * stands alone: `pick--Kia--has` and `Hyundai->Kia` name Kia in any case.
 *
 * THE CAPITALS RULE IS FOR TEXT AS WRITTEN: answer prose, and the names read
 * from it. Alias learning is the one exception. Its checks of whether names a
 * competitor already has cover a name it could learn ignore case
 * (`textContainsAnyBrandAliasInAnyCase`): `Kia` covers `Hyundai-Kia` however
 * either is written, so Canonry never learns a name the rule refuses. Every
 * other check of a name through this matcher reads it as prose does, so for a
 * Kia project a laid-out `Hyundai-Kia` is another business (a recommended
 * competitor), and a Property named `Hyundai-Kia Downtown` does not name the
 * brand. The alias write rules (`competitor-aliases.ts`) are separate: they
 * compare names by key and written words, case-free. A query is read
 * case-free (`prepareQueryMatchText`), as its identity is, so in a query a
 * short key at the end of a hyphenated word never counts: neither
 * `fedex-ups rates` nor `FedEx-UPS rates` names UPS.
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
 * Keys shorter than this match across words only when the words are tight
 * (`WordRuns.tight`). The same length as `MIN_DOMAIN_BRAND_KEY_LENGTH`, the
 * floor a label nobody approved must reach (answer-visibility.ts imports this
 * module, so the number is restated rather than imported).
 */
const SHORT_KEY_LENGTH = 4
const WHITESPACE = /\s/u
const LOWERCASE_LETTER = /\p{Ll}/u
const ENDS_WITH_DIGIT = /\p{N}$/u
const STARTS_WITH_DIGIT = /^\p{N}/u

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
  return lowerForMatch(foldAccents(value.normalize('NFKC')))
}

/**
 * Lowercase, with Greek final sigma read as sigma. JavaScript lowercases a
 * capital sigma by where it sits in the WHOLE string: "ΜΥΘΟΣ" alone ends in
 * final sigma, but inside "ΜΥΘΟΣ's" it stays a plain sigma. Without the fold
 * a name never matches itself written with a possessive, and a word
 * lowercased alone (`aliasOccurrencesAsWritten`) differs from the same word
 * lowercased with its sentence (`brandWords`). Both of this matcher's
 * lowercase steps go through here; the Advanced report kernel keeps its own.
 * It runs on every word of every answer, so it folds only when a final
 * sigma is there.
 */
function lowerForMatch(value: string): string {
  const lower = value.toLocaleLowerCase('en')
  return lower.includes('\u03c2') ? lower.replaceAll('\u03c2', '\u03c3') : lower
}

/**
 * A text's word runs, and for each whether it is TIGHT to the run before it:
 * nothing but punctuation between them (`AT&T`, `V.E.X.`, `Q-V-X`, `Joe's`),
 * and not two digit runs of one number (`1.23`, `1,299`, `24/7`). The first
 * run is never tight. Only short keys need tight joins (`SHORT_KEY_LENGTH`).
 */
interface WordRuns {
  readonly words: readonly string[]
  readonly tight: readonly boolean[]
  /** Where each run starts in the normalized text; it ends `words[i].length` later. */
  readonly starts: readonly number[]
  /**
   * The runs a hyphen joins to the run before: tight to it, with one `-` or
   * `‐` between them and nothing beside it but markdown, an escape, quotes, a
   * full stop or an invisible character (`ups` in `follow-ups` and
   * `Pick-**ups**`; `kia` and `genesis` in `hyundai-kia-genesis`). A dash, an
   * arrow or a separator (`--`, `->`, `|-|`) joins nothing. A short key that
   * starts at one of these runs and ends the hyphenated word, with no hyphen
   * joining the run after it, needs capitals (`keyCounts`).
   */
  readonly hyphenTails: ReadonlySet<number>
}

/** ASCII first: this runs on every word of every answer that reaches the walk. */
function endsWithDigit(word: string): boolean {
  const code = word.charCodeAt(word.length - 1)
  return code < 128 ? code >= 48 && code <= 57 : ENDS_WITH_DIGIT.test(word)
}

function startsWithDigit(word: string): boolean {
  const code = word.charCodeAt(0)
  return code < 128 ? code >= 48 && code <= 57 : STARTS_WITH_DIGIT.test(word)
}

function joinsTightly(previous: string | undefined, word: string, spaced: boolean): boolean {
  return previous !== undefined && !spaced && !(endsWithDigit(previous) && startsWithDigit(word))
}

/**
 * Whitespace in `text` between `from` and `to`, read by character code: the
 * gap between two words is usually one space, and this runs for every word.
 */
function gapHoldsWhitespace(text: string, from: number, to: number): boolean {
  for (let at = from; at < to; at++) {
    const code = text.charCodeAt(at)
    if (code === 32 || (code >= 9 && code <= 13)) return true
    if (code > 127 && WHITESPACE.test(text[at]!)) return true
  }
  return false
}

/**
 * The characters that may stand beside a gap's one hyphen without changing
 * what it is: how the text is written, not what it says. Markdown around a
 * word (`*`, `_`, `` ` ``, `~`), an escape (`\`), an abbreviation's full stop
 * (`U.S.-built`), quotes, `®`, and invisible characters (a soft hyphen, a
 * zero-width space, a combining mark). ASCII first: this runs for every
 * hyphenated word.
 */
const HYPHEN_COMPANION = /^[\u2018\u2019\u201C\u201D\u00AE\p{Cf}\p{M}]$/u

function isHyphenCompanion(text: string, at: number, code: number): boolean {
  if (code < 128) {
    return code === 42 || code === 95 || code === 96 || code === 126 || code === 92
      || code === 46 || code === 39 || code === 34
  }
  return HYPHEN_COMPANION.test(text[at]!)
}

/**
 * Whether the gap in `text` between `from` and `to` is a hyphen: exactly one
 * `-` or `‐` (which NFKC also writes for `‑`, `﹣` and `－`), with nothing
 * beside it but `isHyphenCompanion` characters (`Pick-**ups**`, `pick\-ups`,
 * a soft hyphen after the `-`). A second hyphen makes a dash (`--`,
 * `---`); anything else makes an arrow (`->`, `-→`), a dash (`-—`) or a
 * separator (`|-|` in a compact table, `","-","` in JSON), and the word after
 * any of them stands alone. A hyphen always ends a word segment, so it only
 * ever sits between two of them.
 */
function gapIsHyphen(text: string, from: number, to: number): boolean {
  let hyphens = 0
  for (let at = from; at < to; at++) {
    const code = text.charCodeAt(at)
    if (code === 45 || code === 0x2010) hyphens++
    else if (!isHyphenCompanion(text, at, code)) return false
  }
  return hyphens === 1
}

/**
 * `wordsOfNormalized`'s runs, with their tight joins. Inside one word-like
 * segment the separators are punctuation the segmenter keeps in a word
 * (`v.e.x`, `joe's`, `1.23`), never whitespace, so only the digit rule
 * applies there.
 */
function wordRunsOfNormalized(normalized: string): WordRuns {
  const words: string[] = []
  const tight: boolean[] = []
  const starts: number[] = []
  const hyphenTails = new Set<number>()
  let previous: string | undefined
  let previousEnd = 0
  for (const segment of WORD_SEGMENTER.segment(normalized)) {
    if (!segment.isWordLike) continue
    const text = segment.segment
    const runs = text.match(WORD_RUNS)
    if (!runs) continue
    const spaced = previous !== undefined && gapHoldsWhitespace(normalized, previousEnd, segment.index)
    // Where the run starts in the segment. Nothing between two runs is a
    // letter or digit, so a run's first occurrence after the one before is
    // the run itself. `matchAll` gives the same offsets, but its match
    // objects made every answer's walk about a quarter slower.
    let at = 0
    for (let index = 0; index < runs.length; index++) {
      const word = runs[index]!
      const joined = joinsTightly(previous, word, index === 0 && spaced)
      if (joined && index === 0 && gapIsHyphen(normalized, previousEnd, segment.index)) hyphenTails.add(words.length)
      if (word.length !== text.length) at = text.indexOf(word, at)
      tight.push(joined)
      starts.push(segment.index + at)
      words.push(word)
      previous = word
      at += word.length
    }
    previousEnd = segment.index + text.length
  }
  return { words, tight, starts, hyphenTails }
}

/** The word tokens of an already-normalized string. */
function wordsOfNormalized(normalized: string): string[] {
  const words: string[] = []
  for (const segment of WORD_SEGMENTER.segment(normalized)) {
    if (!segment.isWordLike) continue
    for (const word of segment.segment.match(WORD_RUNS) ?? []) words.push(word)
  }
  return words
}

/**
 * Unicode-aware word tokens for brand identity matching. Compatibility
 * normalization folds presentation variants without changing spelling.
 */
export function brandWords(value: string): string[] {
  return wordsOfNormalized(normalizeForMatch(value))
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
  /**
   * `normalized` before lowercasing, for the one rule that reads case. Read in
   * place, at the offsets of the runs in `normalized` (`capitalsInPlace`).
   * `null` for a text read case-free: a query (`prepareQueryMatchText`).
   */
  readonly written: string | null
}

const wordsByPreparedText = new WeakMap<PreparedBrandMatchText, WordRuns>()

/** Normalize an answer once before checking it against several matchers. */
export function prepareBrandMatchText(text: string | null | undefined): PreparedBrandMatchText | null {
  if (!text) return null
  const written = foldAccents(text.normalize('NFKC'))
  const normalized = lowerForMatch(written)
  return { normalized, stripped: normalized.replace(NON_WORD, ''), written }
}

/**
 * Normalize a QUERY for matching: {@link prepareBrandMatchText}, read
 * case-free. A query's identity ignores case (`normalizeQueryText`), so its
 * class must too, or two spellings of one tracked query could fall in two
 * classes. A short key at the end of a hyphenated word therefore never counts
 * in a query, however it is written: neither `fedex-ups rates` nor
 * `FedEx-UPS rates` names UPS. Every other rule matches as in answer prose.
 *
 * Read case-free here, never by lowercasing the query first: lowercasing
 * leaves a character with no lowercase form as it is, and NFKC may then write
 * it as a capital (mathematical bold `𝐔𝐏𝐒` becomes `UPS`).
 */
export function prepareQueryMatchText(text: string | null | undefined): PreparedBrandMatchText | null {
  const prepared = prepareBrandMatchText(text)
  return prepared && { ...prepared, written: null }
}

function wordsOfPreparedText(prepared: PreparedBrandMatchText): WordRuns {
  const cached = wordsByPreparedText.get(prepared)
  if (cached) return cached
  const runs = wordRunsOfNormalized(prepared.normalized)
  wordsByPreparedText.set(prepared, runs)
  return runs
}

/**
 * Whether runs `start` to `end` of a walk are written with no lowercase
 * letter: `UPS`, never `ups` or `Ups`. Each walk passes its own reading of
 * the text's case to `keyCounts`.
 */
type InCapitals = (start: number, end: number) => boolean

/** A text read case-free (a query): nothing in it is in capitals. */
const NEVER_IN_CAPITALS: InCapitals = () => false

/**
 * `InCapitals` for a prepared text, read in place: `written` from where run
 * `start` begins to where run `end` stops in `normalized`, with no second
 * segmentation. The offsets carry over: after NFKC and the accent fold,
 * lowercasing changes no code point's UTF-16 length (checked over every code
 * point, alone and beside a final sigma), and what sits between two runs is
 * never a letter. A text with no `written` is read case-free.
 */
function capitalsInPlace(prepared: PreparedBrandMatchText, runs: WordRuns): InCapitals {
  const { written } = prepared
  if (written === null) return NEVER_IN_CAPITALS
  return (start, end) => !LOWERCASE_LETTER.test(
    written.slice(runs.starts[start]!, runs.starts[end]! + runs.words[end]!.length),
  )
}

/** `InCapitals` for runs kept as written (`aliasOccurrencesAsWritten`). */
function capitalsOfRuns(written: readonly string[]): InCapitals {
  return (start, end) => {
    for (let at = start; at <= end; at++) {
      if (LOWERCASE_LETTER.test(written[at]!)) return false
    }
    return true
  }
}

/**
 * Whether `candidate`, the words `start` to `end` of one walk step joined,
 * counts as a match: it is a compiled key, and a key shorter than
 * `SHORT_KEY_LENGTH` spans only tight joins (`loose` is false) and, where it
 * ends a hyphenated word (a hyphen joins run `start` to the run before, and
 * none joins the run after `end`), is written in capitals. Every walk below
 * asks this, so they agree. `inCapitals` is the walk's reading of case: in
 * place over a prepared answer (`capitalsInPlace`), over the runs as written
 * (`aliasOccurrencesAsWritten`), always yes for alias learning's checks of
 * names against names (`textContainsAnyBrandAliasInAnyCase`), and always no
 * for a query (`prepareQueryMatchText`).
 */
function keyCounts(
  matcher: BrandAliasMatcher,
  candidate: string,
  loose: boolean,
  hyphenTails: ReadonlySet<number>,
  start: number,
  end: number,
  inCapitals: InCapitals,
): boolean {
  if (!matcher.keys.has(candidate)) return false
  if (candidate.length >= SHORT_KEY_LENGTH) return true
  if (loose) return false
  // The match ends a hyphenated word: a hyphen joins it to the run before,
  // and none joins the run after it.
  const endsHyphenatedWord = hyphenTails.has(start) && !hyphenTails.has(end + 1)
  return !endsHyphenatedWord || inCapitals(start, end)
}

/**
 * Compile approved aliases into a reusable matcher.
 *
 * Exposed rather than hidden because the shape of the work is one alias list
 * against thousands of texts: a caller classifying a whole property's answers
 * should build this once, not once per answer.
 */
export function compileBrandAliases(
  aliases: readonly string[],
  /** Drop names whose key is shorter (an alias floor), keying each name once. */
  minKeyLength = 1,
): BrandAliasMatcher {
  const keys = new Set<string>()
  let longest = 0
  for (const alias of aliases) {
    if (!alias) continue
    const key = brandKeyFromText(alias)
    if (!key || key.length < minKeyLength) continue
    keys.add(key)
    if (key.length > longest) longest = key.length
  }
  return { keys, longest }
}

/**
 * A matcher from brand keys a caller already computed (`brandKeyFromText`),
 * for one that keyed its names to filter them: compiling the names again
 * would key each one twice.
 */
export function compileBrandKeys(keys: Iterable<string>): BrandAliasMatcher {
  const compiled = new Set<string>()
  let longest = 0
  for (const key of keys) {
    if (!key) continue
    compiled.add(key)
    if (key.length > longest) longest = key.length
  }
  return { keys: compiled, longest }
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
 *
 * A key shorter than `SHORT_KEY_LENGTH` matches across words only when every
 * join is tight, and at the end of a hyphenated word only in capitals (see the
 * module header): `is a` never names ISA, and `follow-ups` never names UPS.
 */
export function matcherMatchesText(
  matcher: BrandAliasMatcher,
  text: string | PreparedBrandMatchText | null | undefined,
): boolean {
  if (!text || matcher.keys.size === 0) return false
  const prepared = typeof text === 'string' ? prepareBrandMatchText(text) : text
  if (!prepared) return false
  return preparedTextMatches(matcher, prepared, null)
}

/**
 * {@link matcherMatchesText}'s walk over one prepared text. `inCapitals`, when
 * given, replaces the text's own reading of case
 * ({@link textContainsAnyBrandAliasInAnyCase}).
 */
function preparedTextMatches(
  matcher: BrandAliasMatcher,
  prepared: PreparedBrandMatchText,
  inCapitals: InCapitals | null,
): boolean {
  let possible = false
  for (const key of matcher.keys) {
    if (prepared.stripped.includes(key)) {
      possible = true
      break
    }
  }
  if (!possible) return false

  const runs = wordsOfPreparedText(prepared)
  const { words, tight, hyphenTails } = runs
  const capitals = inCapitals ?? capitalsInPlace(prepared, runs)
  for (let start = 0; start < words.length; start++) {
    let candidate = ''
    let loose = false
    for (let end = start; end < words.length; end++) {
      if (end > start && !tight[end]) loose = true
      candidate += words[end]
      if (keyCounts(matcher, candidate, loose, hyphenTails, start, end, capitals)) return true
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

  const runs = wordsOfPreparedText(prepared)
  const { words, tight, hyphenTails } = runs
  const inCapitals = capitalsInPlace(prepared, runs)
  for (let start = 0; start < words.length; start++) {
    let candidate = ''
    let loose = false
    for (let end = start; end < words.length; end++) {
      if (end > start && !tight[end]) loose = true
      candidate += words[end]
      if (keyCounts(matcher, candidate, loose, hyphenTails, start, end, inCapitals)) found.add(candidate)
      if (candidate.length >= matcher.longest) break
    }
    if (found.size === matcher.keys.size) break
  }
  return found
}

/** A match's first and last word, as indexes into `brandWords` of the text. */
export type BrandWordSpan = readonly [start: number, end: number]

/**
 * WHERE each compiled alias matches: every match as a word span into
 * `brandWords(text)`, from the walk {@link matchedAliasKeys} makes, short-key
 * rules included. For a reader that needs positions (a match inside a longer
 * one, the longest match at each word): a walk rebuilt over `brandWords`
 * would join short names the matcher refuses to (`is a` as ISA) and count
 * the ones it refuses at the end of a hyphenated word (`follow-ups` as UPS).
 */
export function aliasMatchSpans(
  matcher: BrandAliasMatcher,
  text: string | PreparedBrandMatchText | null | undefined,
): Map<string, BrandWordSpan[]> {
  const spans = new Map<string, BrandWordSpan[]>()
  if (!text || matcher.keys.size === 0) return spans
  const prepared = typeof text === 'string' ? prepareBrandMatchText(text) : text
  if (!prepared) return spans
  const runs = wordsOfPreparedText(prepared)
  const { words, tight, hyphenTails } = runs
  const inCapitals = capitalsInPlace(prepared, runs)
  for (let start = 0; start < words.length; start++) {
    let candidate = ''
    let loose = false
    for (let end = start; end < words.length; end++) {
      if (end > start && !tight[end]) loose = true
      candidate += words[end]
      if (keyCounts(matcher, candidate, loose, hyphenTails, start, end, inCapitals)) {
        const found = spans.get(candidate)
        if (found) found.push([start, end])
        else spans.set(candidate, [[start, end]])
      }
      if (candidate.length >= matcher.longest) break
    }
  }
  return spans
}

/**
 * An apostrophe the word segmenter keeps inside one word: straight, and the
 * curly right and left single quotes (`Joe's`, `Joe’s`, `don't`).
 */
const INNER_APOSTROPHE = /^['‘’]$/

/**
 * The word runs of an already-normalized string (exactly `wordsOfNormalized`'s
 * runs, so matching sees the same words), each with the apostrophe that joins
 * it to the run before it inside one written word, or null. `Joe's` is the
 * runs `Joe` and `s`, the second joined by `'`. `tight` and `hyphenTails` are
 * `wordRunsOfNormalized`'s, so short keys join and count the same way.
 */
function wordRunsWithJoiners(normalized: string): {
  runs: string[]
  joiners: (string | null)[]
  tight: boolean[]
  hyphenTails: Set<number>
} {
  const runs: string[] = []
  const joiners: (string | null)[] = []
  const tight: boolean[] = []
  const hyphenTails = new Set<number>()
  // Where the last segment that had runs ends, as in `wordRunsOfNormalized`.
  let segmentEnd = 0
  for (const segment of WORD_SEGMENTER.segment(normalized)) {
    if (!segment.isWordLike) continue
    const spaced = runs.length > 0 && gapHoldsWhitespace(normalized, segmentEnd, segment.index)
    let previousEnd = -1
    for (const match of segment.segment.matchAll(WORD_RUNS)) {
      const between = previousEnd === -1 ? '' : segment.segment.slice(previousEnd, match.index)
      const joined = joinsTightly(runs.at(-1), match[0], previousEnd === -1 && spaced)
      if (joined && previousEnd === -1 && gapIsHyphen(normalized, segmentEnd, segment.index)) hyphenTails.add(runs.length)
      tight.push(joined)
      runs.push(match[0])
      joiners.push(previousEnd !== -1 && INNER_APOSTROPHE.test(between) ? between : null)
      previousEnd = match.index + match[0].length
    }
    if (previousEnd !== -1) segmentEnd = segment.index + segment.segment.length
  }
  return { runs, joiners, tight, hyphenTails }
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
 * a lowercase word.
 */
export function aliasOccurrencesAsWritten(
  matcher: BrandAliasMatcher,
  text: string | null | undefined,
): Map<string, string[][]> {
  const found = new Map<string, string[][]>()
  if (!text || matcher.keys.size === 0) return found
  const { runs, joiners, tight, hyphenTails } = wordRunsWithJoiners(foldAccents(text.normalize('NFKC')))
  const lower = runs.map(lowerForMatch)
  const inCapitals = capitalsOfRuns(runs)
  const writtenWords = (start: number, end: number): string[] => {
    const words: string[] = []
    for (let at = start; at <= end; at++) {
      const joiner = joiners[at]
      if (at > start && joiner) words[words.length - 1] += joiner + runs[at]!
      else words.push(runs[at]!)
    }
    return words
  }
  for (let start = 0; start < lower.length; start++) {
    let candidate = ''
    let loose = false
    for (let end = start; end < lower.length; end++) {
      if (end > start && !tight[end]) loose = true
      candidate += lower[end]
      if (keyCounts(matcher, candidate, loose, hyphenTails, start, end, inCapitals)) {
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

/** Every case counts: the capitals rule never refuses a match. */
const IN_ANY_CASE: InCapitals = () => true

/**
 * {@link textContainsAnyBrandAlias} with the capitals rule off: a short key at
 * the end of a hyphenated word counts however it is written, so `Hyundai-Kia`
 * holds `Kia`. Every other rule still holds: complete words, and tight joins
 * for a short key.
 *
 * For alias learning only (do a competitor's own names already cover a name it
 * could learn?), never answer prose and never the matcher's other name checks,
 * which read a name as prose does. A learned name matches answers in any case
 * once its key is 4 letters or longer, so a check that read capitals would let
 * `kia.com` learn "Hyundai-Kia" and then count "the hyundai-kia group" for
 * Kia, which the capitals rule refuses.
 */
export function textContainsAnyBrandAliasInAnyCase(
  text: string | null | undefined,
  aliases: readonly string[],
): boolean {
  const matcher = compileBrandAliases(aliases)
  if (!text || matcher.keys.size === 0) return false
  const prepared = prepareBrandMatchText(text)
  return prepared !== null && preparedTextMatches(matcher, prepared, IN_ANY_CASE)
}
