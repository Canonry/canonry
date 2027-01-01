/**
 * Pure sitemap classifier for a later measurement-target route. It deliberately
 * accepts only literal path templates: caller input is never compiled as regex.
 */

import crypto from 'node:crypto'
import { measurementStableKeySchema, normalizeMeasurementHost, compareText, sortedUnique } from '@canonry/canonry-contracts'

export type MeasurementDiscoveryClassification = 'proposed' | 'alias' | 'shared' | 'unmatched' | 'excluded'

export type MeasurementDiscoveryReason =
  | 'primary-match'
  | 'exact-slug-match'
  | 'excluded-slug'
  | 'shared-path'
  | 'unmatched-path'
  | 'alias-without-primary'

export type MeasurementDiscoveryDiagnosticKind = 'invalid-url' | 'unowned-host' | 'duplicate-url' | 'url-cap-reached'

export type MeasurementDiscoverySlugPatternKind = 'exact' | 'prefix' | 'suffix' | 'contains'

/** A safe, declarative slug matcher. `value` is matched as text, never as regex. */
export interface MeasurementDiscoverySlugPattern {
  kind: MeasurementDiscoverySlugPatternKind
  value: string
}

/** A literal host plus a path template containing exactly one `{slug}` segment. */
export interface MeasurementDiscoveryRouteRule {
  host: string
  pathTemplate: string
}

export interface MeasurementDiscoveryRules {
  primary: MeasurementDiscoveryRouteRule
  aliases?: readonly MeasurementDiscoveryRouteRule[]
  /** Simple suffix exclusions such as `-metro`. */
  excludedSlugSuffixes?: readonly string[]
  /** Bounded text matching for exclusions that are not suffixes. */
  excludedSlugPatterns?: readonly MeasurementDiscoverySlugPattern[]
}

export interface MeasurementDiscoveryInput {
  /** Base domains or exact hosts that this instance is allowed to classify. */
  ownedHosts: readonly string[]
  /** Leave out to list the folders and diagnostics without classifying anything. */
  rules?: MeasurementDiscoveryRules
  /** Sitemap URLs already collected by the caller. This function performs no I/O. */
  urls: readonly string[]
  /** Maximum number of unique canonical URLs to classify. Remaining URLs are reported as truncated. */
  maxUrls: number
}

export interface MeasurementDiscoveryItem {
  /** Canonical URL when it could be parsed; otherwise the original input string. */
  url: string
  canonicalUrl: string | null
  classification: Exclude<MeasurementDiscoveryClassification, 'proposed' | 'alias'>
  reason: Exclude<MeasurementDiscoveryReason, 'primary-match' | 'exact-slug-match'>
}

export interface MeasurementDiscoveryDiagnostic {
  kind: MeasurementDiscoveryDiagnosticKind
  url: string
  canonicalUrl: string | null
  duplicateOf?: string
}

export interface MeasurementDiscoveryCandidate {
  classification: 'proposed'
  reason: 'primary-match'
  stableKey: string
  slug: string
  label: string
  primaryUrl: string
  aliasCoverageUrls: string[]
}

export interface MeasurementDiscoveryAlias {
  classification: 'alias'
  reason: 'exact-slug-match'
  slug: string
  url: string
  targetStableKey: string
}

/** A folder of owned pages, written as the primary rule that proposes a Target for each page in it. */
export interface MeasurementDiscoveryFolder {
  host: string
  pathTemplate: string
  pages: number
  exampleUrl: string
}

export interface MeasurementDiscoveryResult {
  /** Every folder with a page that can become a Target, largest first. */
  folders: MeasurementDiscoveryFolder[]
  proposed: MeasurementDiscoveryCandidate[]
  aliases: MeasurementDiscoveryAlias[]
  shared: MeasurementDiscoveryItem[]
  unmatched: MeasurementDiscoveryItem[]
  excluded: MeasurementDiscoveryItem[]
  diagnostics: MeasurementDiscoveryDiagnostic[]
}

export class MeasurementDiscoveryConfigurationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'MeasurementDiscoveryConfigurationError'
  }
}

interface CompiledRouteRule {
  host: string
  segments: string[]
  slugIndex: number
}

interface CompiledRules {
  primary: CompiledRouteRule
  aliases: CompiledRouteRule[]
  excludedSlugSuffixes: string[]
  excludedSlugPatterns: MeasurementDiscoverySlugPattern[]
}

interface ParsedSitemapUrl {
  sourceUrl: string
  canonicalUrl: string
  host: string
  pathSegments: string[]
}

interface PrimaryMatch {
  slug: string
  stableKey: string
  url: string
}

interface AliasMatch {
  slug: string
  url: string
}

function normalizeDeclaredHost(value: string, label: string): string {
  const normalized = value.trim().toLowerCase().replace(/\.$/, '')
  if (!normalized || normalized.includes('://') || normalized.includes('/') || normalized.includes('@')) {
    throw new MeasurementDiscoveryConfigurationError(`${label} must be a hostname`)
  }

  try {
    const parsed = new URL(`https://${normalized}`)
    if (parsed.hostname !== normalized || parsed.port || parsed.username || parsed.password) {
      throw new MeasurementDiscoveryConfigurationError(`${label} must be a hostname without a port`)
    }
    return normalizeMeasurementHost(parsed.hostname)
  } catch (error) {
    if (error instanceof MeasurementDiscoveryConfigurationError) throw error
    throw new MeasurementDiscoveryConfigurationError(`${label} must be a valid hostname`)
  }
}

function isOwnedHost(host: string, ownedHosts: readonly string[]): boolean {
  return ownedHosts.some((ownedHost) => host === ownedHost || host.endsWith(`.${ownedHost}`))
}

function decodeSegment(value: string): string | null {
  try {
    const decoded = decodeURIComponent(value)
    return decoded.includes('/') ? null : decoded
  } catch {
    return null
  }
}

function compilePathTemplate(pathTemplate: string, label: string): { segments: string[]; slugIndex: number } {
  if (!pathTemplate.startsWith('/') || pathTemplate.includes('?') || pathTemplate.includes('#')) {
    throw new MeasurementDiscoveryConfigurationError(`${label} must be an absolute path template`)
  }

  const rawSegments = pathTemplate.split('/').slice(1)
  while (rawSegments.at(-1) === '') rawSegments.pop()
  if (rawSegments.length === 0 || rawSegments.some((segment) => segment === '')) {
    throw new MeasurementDiscoveryConfigurationError(`${label} must not contain empty path segments`)
  }

  const slugIndexes = rawSegments
    .map((segment, index) => (segment === '{slug}' ? index : -1))
    .filter((index) => index >= 0)
  if (slugIndexes.length !== 1) {
    throw new MeasurementDiscoveryConfigurationError(`${label} must contain exactly one {slug} path segment`)
  }

  const segments = rawSegments.map((segment) => {
    if (segment === '{slug}') return segment
    const decoded = decodeSegment(segment)
    if (decoded === null || decoded.length === 0) {
      throw new MeasurementDiscoveryConfigurationError(`${label} contains an invalid literal path segment`)
    }
    return decoded
  })
  return { segments, slugIndex: slugIndexes[0]! }
}

function compileRouteRule(
  rule: MeasurementDiscoveryRouteRule,
  label: string,
  ownedHosts: readonly string[],
): CompiledRouteRule {
  const host = normalizeDeclaredHost(rule.host, `${label}.host`)
  if (!isOwnedHost(host, ownedHosts)) {
    throw new MeasurementDiscoveryConfigurationError(`${label}.host must be within ownedHosts`)
  }
  const template = compilePathTemplate(rule.pathTemplate, `${label}.pathTemplate`)
  return { host, ...template }
}

function normalizePatternValue(value: string, label: string): string {
  const normalized = value.trim().toLowerCase()
  if (!normalized) throw new MeasurementDiscoveryConfigurationError(`${label} must not be empty`)
  return normalized
}

function compileOwnedHosts(values: readonly string[]): string[] {
  const ownedHosts = sortedUnique(values.map((host, index) => normalizeDeclaredHost(host, `ownedHosts[${index}]`)))
  if (ownedHosts.length === 0) {
    throw new MeasurementDiscoveryConfigurationError('ownedHosts must contain at least one hostname')
  }
  return ownedHosts
}

function compileRules(rules: MeasurementDiscoveryRules, ownedHosts: readonly string[]): CompiledRules {
  const primary = compileRouteRule(rules.primary, 'rules.primary', ownedHosts)
  const aliases = (rules.aliases ?? []).map((rule, index) =>
    compileRouteRule(rule, `rules.aliases[${index}]`, ownedHosts),
  )
  if (aliases.some((alias) => alias.host === primary.host)) {
    throw new MeasurementDiscoveryConfigurationError('alias rules must use another owned host')
  }

  const excludedSlugSuffixes = sortedUnique(
    (rules.excludedSlugSuffixes ?? []).map((value, index) =>
      normalizePatternValue(value, `rules.excludedSlugSuffixes[${index}]`),
    ),
  )
  const excludedSlugPatterns = (rules.excludedSlugPatterns ?? [])
    .map((pattern, index) => ({
      kind: pattern.kind,
      value: normalizePatternValue(pattern.value, `rules.excludedSlugPatterns[${index}].value`),
    }))
    .sort((a, b) => compareText(`${a.kind}:${a.value}`, `${b.kind}:${b.value}`))

  return { primary, aliases, excludedSlugSuffixes, excludedSlugPatterns }
}

function parseSitemapUrl(value: string): ParsedSitemapUrl | null {
  try {
    const parsed = new URL(value)
    if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || parsed.username || parsed.password || parsed.port) return null

    const rawSegments = parsed.pathname.split('/').slice(1)
    while (rawSegments.at(-1) === '') rawSegments.pop()
    if (rawSegments.some((segment) => segment === '')) return null

    const pathSegments: string[] = []
    for (const rawSegment of rawSegments) {
      const decoded = decodeSegment(rawSegment)
      if (decoded === null) return null
      pathSegments.push(decoded)
    }
    const path = pathSegments.length === 0 ? '/' : `/${pathSegments.map(encodeURIComponent).join('/')}`
    const host = normalizeMeasurementHost(parsed.hostname)
    const canonicalUrl = `${parsed.protocol}//${host}${path}`
    return { sourceUrl: value, canonicalUrl, host, pathSegments }
  } catch {
    return null
  }
}

/** One page, whichever protocol, `www.`, query, trailing slash or letter case its address is written with. */
export function sitemapPageKey(url: string): string | null {
  const page = parseSitemapUrl(url)
  return page && [page.host, ...page.pathSegments].map(part => part.trim().toLowerCase()).join('/')
}

function slugForRule(url: ParsedSitemapUrl, rule: CompiledRouteRule): string | null {
  if (url.host !== rule.host || url.pathSegments.length !== rule.segments.length) return null
  for (let index = 0; index < rule.segments.length; index += 1) {
    if (index === rule.slugIndex) continue
    if (url.pathSegments[index] !== rule.segments[index]) return null
  }
  const slug = url.pathSegments[rule.slugIndex]!.trim().toLowerCase()
  return slug ? slug : null
}

function isExcludedSlug(slug: string, rules: CompiledRules): boolean {
  if (rules.excludedSlugSuffixes.some((suffix) => slug.endsWith(suffix))) return true
  return rules.excludedSlugPatterns.some((pattern) => {
    switch (pattern.kind) {
      case 'exact':
        return slug === pattern.value
      case 'prefix':
        return slug.startsWith(pattern.value)
      case 'suffix':
        return slug.endsWith(pattern.value)
      case 'contains':
        return slug.includes(pattern.value)
    }
  })
}

function labelForSlug(slug: string): string {
  return slug
    .split('-')
    .flatMap((word) => word.split('_'))
    .filter(Boolean)
    .map((word) => `${word[0]!.toUpperCase()}${word.slice(1)}`)
    .join(' ')
}

/** The slug itself where a key can hold it. Otherwise its plain letters, and a digest that keeps such slugs apart. */
function stableKeyForSlug(slug: string): string {
  const stableKey = `target-${slug}`
  if (measurementStableKeySchema.safeParse(stableKey).success) return stableKey
  const letters = slug.normalize('NFKD').replace(/\p{M}/gu, '').replace(/[^\w.~]+/g, '-').replace(/^-|-$/g, '').slice(0, 80)
  const digest = crypto.createHash('sha256').update(slug).digest('hex').slice(0, 10)
  return ['target', letters, digest].filter(Boolean).join('-')
}

function item(
  url: string,
  classification: MeasurementDiscoveryItem['classification'],
  reason: MeasurementDiscoveryItem['reason'],
): MeasurementDiscoveryItem {
  return { url, canonicalUrl: url, classification, reason }
}

/**
 * Group owned pages by the folder that holds them, so a caller can pick a route
 * rule from the sitemap instead of writing one blind. A slug counts once, so
 * `pages` is what the folder's rule proposes.
 */
function sitemapFolders(pages: readonly ParsedSitemapUrl[]): MeasurementDiscoveryFolder[] {
  const folders = new Map<string, Omit<MeasurementDiscoveryFolder, 'pages'> & { slugs: Set<string> }>()
  for (const page of pages) {
    const slug = page.pathSegments.at(-1)?.trim().toLowerCase()
    if (!slug) continue
    const pathTemplate = `/${[...page.pathSegments.slice(0, -1).map(encodeURIComponent), '{slug}'].join('/')}`
    const key = `${page.host}${pathTemplate}`
    const folder = folders.get(key)
    if (folder) folder.slugs.add(slug)
    else folders.set(key, { host: page.host, pathTemplate, exampleUrl: page.canonicalUrl, slugs: new Set([slug]) })
  }
  return [...folders.values()]
    .map(({ slugs, ...folder }) => ({ ...folder, pages: slugs.size }))
    .sort((a, b) => b.pages - a.pages || compareText(a.host, b.host) || compareText(a.pathTemplate, b.pathTemplate))
}

/**
 * Classify already-collected sitemap URLs into deterministic, reviewable target
 * proposals. The function is pure: it does not inspect a database, fetch a
 * sitemap, generate queries, or infer routes beyond the supplied literal rules.
 */
export function classifyMeasurementSitemapUrls(input: MeasurementDiscoveryInput): MeasurementDiscoveryResult {
  if (!Number.isSafeInteger(input.maxUrls) || input.maxUrls < 0) {
    throw new MeasurementDiscoveryConfigurationError('maxUrls must be a non-negative safe integer')
  }
  const ownedHosts = compileOwnedHosts(input.ownedHosts)
  const rules = input.rules ? compileRules(input.rules, ownedHosts) : null

  const canonicalGroups = new Map<string, ParsedSitemapUrl[]>()
  const diagnostics: MeasurementDiscoveryDiagnostic[] = []
  for (const sourceUrl of input.urls) {
    const parsed = parseSitemapUrl(sourceUrl)
    if (!parsed) {
      diagnostics.push({ kind: 'invalid-url', url: sourceUrl, canonicalUrl: null })
      continue
    }
    const group = canonicalGroups.get(parsed.canonicalUrl)
    if (group) group.push(parsed)
    else canonicalGroups.set(parsed.canonicalUrl, [parsed])
  }

  const candidatesBySlug = new Map<string, PrimaryMatch>()
  const aliasesBySlug = new Map<string, AliasMatch[]>()
  const shared: MeasurementDiscoveryItem[] = []
  const unmatched: MeasurementDiscoveryItem[] = []
  const excluded: MeasurementDiscoveryItem[] = []
  const owned: ParsedSitemapUrl[] = []
  const canonicalEntries = [...canonicalGroups.entries()].sort(([a], [b]) => compareText(a, b))
  let classifiedUrlCount = 0

  for (const [canonicalUrl, group] of canonicalEntries) {
    const orderedGroup = [...group].sort((a, b) => compareText(a.sourceUrl, b.sourceUrl))
    const representative = orderedGroup[0]!
    for (let index = 1; index < orderedGroup.length; index += 1) {
      diagnostics.push({
        kind: 'duplicate-url',
        url: orderedGroup[index]!.sourceUrl,
        canonicalUrl,
        duplicateOf: canonicalUrl,
      })
    }

    if (classifiedUrlCount >= input.maxUrls) {
      diagnostics.push({ kind: 'url-cap-reached', url: canonicalUrl, canonicalUrl })
      continue
    }
    classifiedUrlCount += 1
    if (!isOwnedHost(representative.host, ownedHosts)) {
      diagnostics.push({ kind: 'unowned-host', url: canonicalUrl, canonicalUrl })
      continue
    }
    owned.push(representative)
    if (!rules) continue

    const primarySlug = slugForRule(representative, rules.primary)
    if (primarySlug !== null) {
      if (isExcludedSlug(primarySlug, rules)) {
        excluded.push(item(canonicalUrl, 'excluded', 'excluded-slug'))
      } else if (!candidatesBySlug.has(primarySlug)) {
        candidatesBySlug.set(primarySlug, { slug: primarySlug, stableKey: stableKeyForSlug(primarySlug), url: canonicalUrl })
      }
      continue
    }

    let aliasSlug: string | null = null
    for (const aliasRule of rules.aliases) {
      const matchedSlug = slugForRule(representative, aliasRule)
      if (matchedSlug !== null) {
        aliasSlug = matchedSlug
        break
      }
    }
    if (aliasSlug !== null) {
      if (isExcludedSlug(aliasSlug, rules)) {
        excluded.push(item(canonicalUrl, 'excluded', 'excluded-slug'))
      } else {
        const matches = aliasesBySlug.get(aliasSlug) ?? []
        matches.push({ slug: aliasSlug, url: canonicalUrl })
        aliasesBySlug.set(aliasSlug, matches)
      }
      continue
    }

    const isSharedRoot =
      representative.host === rules.primary.host &&
      representative.pathSegments.length === rules.primary.segments.length - 1 &&
      rules.primary.segments.slice(0, -1).every((segment, index) => representative.pathSegments[index] === segment)
    if (isSharedRoot) shared.push(item(canonicalUrl, 'shared', 'shared-path'))
    else unmatched.push(item(canonicalUrl, 'unmatched', 'unmatched-path'))
  }

  const proposed = [...candidatesBySlug.values()]
    .map(({ slug, stableKey, url }) => {
      const aliasCoverageUrls = sortedUnique((aliasesBySlug.get(slug) ?? []).map((match) => match.url))
      return {
        classification: 'proposed' as const,
        reason: 'primary-match' as const,
        stableKey,
        slug,
        label: labelForSlug(slug),
        primaryUrl: url,
        aliasCoverageUrls,
      }
    })
    .sort((a, b) => compareText(a.stableKey, b.stableKey))

  const aliases: MeasurementDiscoveryAlias[] = []
  for (const [slug, matches] of aliasesBySlug) {
    const target = candidatesBySlug.get(slug)
    if (target) {
      for (const match of matches) {
        aliases.push({
          classification: 'alias',
          reason: 'exact-slug-match',
          slug,
          url: match.url,
          targetStableKey: target.stableKey,
        })
      }
      continue
    }
    for (const match of matches) unmatched.push(item(match.url, 'unmatched', 'alias-without-primary'))
  }

  const sortItems = <T extends MeasurementDiscoveryItem>(items: T[]): T[] =>
    items.sort((a, b) => compareText(a.url, b.url))
  return {
    folders: sitemapFolders(owned),
    proposed,
    aliases: aliases.sort((a, b) => compareText(a.url, b.url)),
    shared: sortItems(shared),
    unmatched: sortItems(unmatched),
    excluded: sortItems(excluded),
    diagnostics: diagnostics.sort((a, b) => compareText(`${a.kind}:${a.url}`, `${b.kind}:${b.url}`)),
  }
}
