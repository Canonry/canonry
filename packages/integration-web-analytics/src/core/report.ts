import {
  WEB_ANALYTICS_OTHER_LANDING_PAGES,
  WEB_ANALYTICS_UNKNOWN_LANDING_PAGE,
  isCalendarDate,
  webAnalyticsSignalSchema,
  type WebAnalyticsProviderDescriptor,
} from '@canonry/canonry-contracts'
import { aiEngineForWebAnalyticsSource } from './ai-sources.js'
import type { WebAnalyticsAiReferralReport, WebAnalyticsAiReferralRow, WebAnalyticsDateRange, WebAnalyticsReport } from './types.js'

/** A source value longer than this names no AI engine and is not stored. */
const MAX_SOURCE_CHARS = 255
const MAX_LANDING_PAGE_CHARS = 2_048

/** An adapter returned something outside the shared contract: a bug in the adapter, never retried. */
export class WebAnalyticsAdapterError extends Error {
  constructor(provider: string, message: string) {
    super(`${provider} adapter: ${message}`)
    this.name = 'WebAnalyticsAdapterError'
  }
}

function isUrlShaped(value: string): boolean {
  return value.includes('://') || value.startsWith('//')
}

/** A value that carries a host: a dot, or any URL punctuation (path, query, fragment, port, userinfo). */
const HOST_BEARING = /[./?#@:\\]/
/** Dot-separated labels of letters, digits, `-` and `_` (app ids and campaign tags use `_`). */
const BARE_HOST = /^[a-z0-9_-]+(?:\.[a-z0-9_-]+)*$/
/** A scheme with an authority (`https://`, `android-app://`). */
const SCHEME_PREFIX = /^[a-z][a-z0-9+.-]*:\/\//i

/**
 * The bare host of a host-bearing value: the scheme, userinfo, port, path,
 * query and fragment removed, lowercased, without trailing dots. Accepts a
 * URL with or without a scheme (`chatgpt.com/c/abc?x=y`), `//host`, and an
 * app link (`android-app://com.openai.chatgpt/`). Null when no valid host
 * remains (an IPv6 literal names no AI engine).
 */
function bareHost(value: string): string | null {
  let rest = value
  const scheme = SCHEME_PREFIX.exec(rest)
  if (scheme) rest = rest.slice(scheme[0].length)
  else if (rest.startsWith('//')) rest = rest.slice(2)
  rest = rest.split(/[/?#\\]/, 1)[0] ?? ''
  const userinfo = rest.lastIndexOf('@')
  if (userinfo >= 0) rest = rest.slice(userinfo + 1)
  rest = rest.replace(/:\d*$/, '').toLowerCase().replace(/\.+$/, '')
  return BARE_HOST.test(rest) ? rest : null
}

/**
 * The source value to store. Anything that carries a host (a referrer URL
 * with or without a scheme, a host with a port, userinfo, odd case or a
 * trailing dot) is cut to its bare host, so a path or query (a conversation
 * id, a search) is never stored. A campaign tag without a host (`chatgpt`,
 * `perplexity_ai`) is kept as the provider reported it. Null when nothing
 * storable is left.
 */
export function storedWebAnalyticsSource(value: string): string | null {
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > MAX_SOURCE_CHARS) return null
  return HOST_BEARING.test(trimmed) ? bareHost(trimmed) : trimmed
}

/** A stored page: its bare host (empty when unknown) and its path. */
export interface StoredWebAnalyticsPage {
  host: string
  landingPage: string
}

/**
 * The page to store: its host and its path, without query string or
 * fragment, so no identifier a URL may carry is stored. A full URL keeps its
 * bare host, so the same path on two sites stays two pages; a path has no
 * host. An empty value is the shared "not set" page.
 */
export function storedWebAnalyticsPage(value: string): StoredWebAnalyticsPage {
  const trimmed = value.trim()
  if (!trimmed) return { host: '', landingPage: WEB_ANALYTICS_UNKNOWN_LANDING_PAGE }
  if (trimmed === WEB_ANALYTICS_OTHER_LANDING_PAGES || trimmed === WEB_ANALYTICS_UNKNOWN_LANDING_PAGE) return { host: '', landingPage: trimmed }
  let host = ''
  let path = trimmed
  if (isUrlShaped(trimmed)) {
    try {
      const url = new URL(trimmed.startsWith('//') ? `https:${trimmed}` : trimmed)
      host = bareHost(url.host) ?? ''
      path = url.pathname
    } catch {
      path = trimmed
    }
  }
  path = path.split(/[?#]/, 1)[0] ?? ''
  if (!path) path = '/'
  return { host, landingPage: path.length > MAX_LANDING_PAGE_CHARS ? path.slice(0, MAX_LANDING_PAGE_CHARS) : path }
}

function requireCount(provider: string, value: unknown, where: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw new WebAnalyticsAdapterError(provider, `${where} count must be a non-negative integer, got ${String(value)}`)
  }
  return value
}

/**
 * Check an adapter's report against the shared contract and classify it:
 * every date inside the range, one total per day, every row on a day with a
 * total, whole non-negative counts. Each row's engine comes from the shared
 * AI-referrer classification; a row whose source names no engine is dropped
 * and counted, and rows that land on the same day, signal, source, host and
 * path are added together.
 */
export function normalizeWebAnalyticsReport(
  descriptor: WebAnalyticsProviderDescriptor,
  range: WebAnalyticsDateRange,
  report: WebAnalyticsReport,
): Omit<WebAnalyticsAiReferralReport, 'provider' | 'startDate' | 'endDate' | 'requests'> {
  const provider = descriptor.displayName

  const totals = new Map<string, { count: number; aiComplete: boolean }>()
  for (const day of report.dailyTotals) {
    if (!isCalendarDate(day.date)) throw new WebAnalyticsAdapterError(provider, `invalid calendar date ${day.date}`)
    if (day.date < range.startDate || day.date > range.endDate) throw new WebAnalyticsAdapterError(provider, `daily total for ${day.date} is outside ${range.startDate} to ${range.endDate}`)
    if (totals.has(day.date)) throw new WebAnalyticsAdapterError(provider, `two daily totals for ${day.date}`)
    totals.set(day.date, { count: requireCount(provider, day.count, `daily total for ${day.date}`), aiComplete: day.aiComplete !== false })
  }

  const merged = new Map<string, WebAnalyticsAiReferralRow>()
  let droppedRows = 0
  for (const row of report.rows) {
    if (!totals.has(row.date)) throw new WebAnalyticsAdapterError(provider, `row for ${row.date} has no daily total`)
    const signal = webAnalyticsSignalSchema.safeParse(row.signal)
    if (!signal.success) throw new WebAnalyticsAdapterError(provider, `unknown signal ${String(row.signal)}`)
    const count = requireCount(provider, row.count, `row for ${row.date}`)
    if (count === 0) continue
    const source = storedWebAnalyticsSource(row.source)
    const engine = source === null ? null : aiEngineForWebAnalyticsSource(source)
    if (source === null || engine === null) {
      droppedRows += 1
      continue
    }
    // The host is part of the key: the same path on two sites is two pages.
    const { host, landingPage } = storedWebAnalyticsPage(row.landingPage)
    const key = JSON.stringify([row.date, signal.data, source, host, landingPage])
    const existing = merged.get(key)
    if (existing) existing.count += count
    else merged.set(key, { date: row.date, signal: signal.data, source, host, landingPage, count, engine })
  }

  // AI referrals are a subset of the counted traffic. A day whose AI count
  // exceeds its total was answered inconsistently (counts read at different
  // moments, for one), so neither number is stored: the day stays unmeasured.
  const aiByDate = new Map<string, number>()
  for (const row of merged.values()) aiByDate.set(row.date, (aiByDate.get(row.date) ?? 0) + row.count)
  const droppedDays = [...aiByDate.entries()]
    .filter(([date, count]) => count > (totals.get(date)?.count ?? 0))
    .map(([date]) => date)
    .sort()
  const dropped = new Set(droppedDays)

  const rows = [...merged.values()].filter(row => !dropped.has(row.date)).sort((a, b) => (
    a.date.localeCompare(b.date) || a.signal.localeCompare(b.signal) || a.source.localeCompare(b.source)
    || a.host.localeCompare(b.host) || a.landingPage.localeCompare(b.landingPage)
  ))
  const dailyTotals = [...totals.entries()]
    .filter(([date]) => !dropped.has(date))
    .map(([date, total]) => ({ date, count: total.count, aiComplete: total.aiComplete }))
    .sort((a, b) => a.date.localeCompare(b.date))
  return { dailyTotals, rows, breakdownCapped: report.breakdownCapped === true, droppedRows, droppedDays }
}
