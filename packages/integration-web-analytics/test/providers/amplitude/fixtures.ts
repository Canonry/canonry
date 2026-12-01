/**
 * Amplitude Dashboard REST API responses for tests. DOCUMENTATION-DERIVED, NOT
 * CAPTURED: no live Amplitude project was called.
 *
 * - Event Segmentation follows the one documented example at
 *   https://amplitude.com/docs/apis/analytics/dashboard-rest (fetched
 *   2026-12-01): `{ data: { series, seriesLabels, seriesCollapsed, xValues } }`,
 *   string labels, `seriesCollapsed` one `[{ value }]` per group, `xValues` as
 *   `YYYY-MM-DD`. Values, labels and dates here are synthetic.
 * - The documentation shows no response for an inline `group_by` or for a
 *   request without a group-by. Third-party clients report `[index, "value"]`
 *   label pairs for an inline `group_by`; `PAIR_LABELS_SEGMENTATION` covers that
 *   form. Confirm both against a real project before relying on them.
 * - The events list follows the documented example for `GET /api/2/events/list`
 *   on the same page, every documented field kept.
 */

export const DATES = ['2026-11-28', '2026-11-29', '2026-11-30'] as const
export const RANGE = { startDate: DATES[0], endDate: DATES[2] }

function segmentation(groups: ReadonlyArray<readonly [label: unknown, values: readonly number[]]>) {
  return {
    data: {
      series: groups.map(([, values]) => [...values]),
      seriesLabels: groups.map(([label]) => label),
      seriesCollapsed: groups.map(([, values]) => [{ value: values.reduce((sum, value) => sum + value, 0) }]),
      xValues: [...DATES],
    },
  }
}

/** Every `[Amplitude] Page Viewed` event per day (no group-by). */
export const TOTALS_SEGMENTATION = segmentation([[0, [1200, 1350, 980]]])

/**
 * Referrers containing an AI fragment, grouped by `referring_domain`. The
 * `notchatgpt.com` lookalike matches the "contains" filter but is not ChatGPT.
 */
export const REFERRER_SEGMENTATION = segmentation([
  ['chatgpt.com', [14, 9, 11]],
  ['www.perplexity.ai', [3, 0, 2]],
  ['notchatgpt.com', [5, 5, 5]],
  ['gemini.google.com', [0, 0, 0]],
])

/** `utm_source` on page views with no referrer, grouped by `utm_source`. */
export const UTM_SEGMENTATION = segmentation([
  ['chatgpt.com', [4, 2, 0]],
  ['newsletter', [7, 1, 3]],
])

/** ChatGPT-referred page views by page. Day one is 1 short of the source total. */
export const CHATGPT_PAGES_SEGMENTATION = segmentation([
  ['/pricing', [8, 5, 7]],
  ['/', [5, 4, 4]],
])

export const PERPLEXITY_PAGES_SEGMENTATION = segmentation([
  ['/blog/guide', [3, 0, 2]],
])

/** ChatGPT app arrivals (no referrer) by page; one page view had no page property. */
export const CHATGPT_UTM_PAGES_SEGMENTATION = segmentation([
  ['/pricing', [3, 2, 0]],
  ['(none)', [1, 0, 0]],
])

/** The inline `group_by` label form third-party clients report: `[index, "value"]`. */
export const PAIR_LABELS_SEGMENTATION = segmentation([
  [[0, 'chatgpt.com'], [2, 1, 0]],
  [[0, 'claude.ai'], [0, 1, 1]],
])

/** `GET /api/2/events/list`, every documented field kept. */
export const EVENTS_LIST = {
  data: [
    {
      non_active: false,
      value: '[Amplitude] Page Viewed',
      totals: 1505645,
      deleted: false,
      flow_hidden: false,
      hidden: false,
      display: '[Amplitude] Page Viewed',
    },
    {
      non_active: false,
      value: 'Add Friends',
      totals: 193167,
      deleted: false,
      flow_hidden: false,
      hidden: false,
      display: 'Add Friends',
    },
  ],
}

/** The `e` event definition a request carried, parsed from its URL. */
export function eventOf(url: string): { event_type: string; filters?: Array<{ subprop_key: string; subprop_op: string; subprop_value: string[] }>; group_by?: Array<{ value: string }> } {
  return JSON.parse(new URL(url).searchParams.get('e') ?? '{}') as ReturnType<typeof eventOf>
}

/**
 * A fake Amplitude for the default settings: answers each request of the
 * AI-referral plan with the fixture above, and records every URL asked.
 */
export function fakeAmplitude(overrides: { eventsList?: unknown } = {}): { fetchImpl: typeof fetch; urls: string[]; authorizations: string[] } {
  const urls: string[] = []
  const authorizations: string[] = []
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    urls.push(url)
    authorizations.push(new Headers(init?.headers).get('authorization') ?? '')
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
    if (url.includes('/api/2/events/list')) return json(overrides.eventsList ?? EVENTS_LIST)
    const event = eventOf(url)
    const groupBy = event.group_by?.[0]?.value
    const filter = (key: string) => event.filters?.find(entry => entry.subprop_key === key)
    if (!groupBy) return json(TOTALS_SEGMENTATION)
    if (groupBy === 'referring_domain') return json(REFERRER_SEGMENTATION)
    if (groupBy === 'utm_source') return json(UTM_SEGMENTATION)
    const referrer = filter('referring_domain')
    if (referrer?.subprop_op === 'is' && referrer.subprop_value[0] === 'chatgpt.com') return json(CHATGPT_PAGES_SEGMENTATION)
    if (referrer?.subprop_op === 'is' && referrer.subprop_value[0] === 'www.perplexity.ai') return json(PERPLEXITY_PAGES_SEGMENTATION)
    if (filter('utm_source')?.subprop_value[0] === 'chatgpt.com') return json(CHATGPT_UTM_PAGES_SEGMENTATION)
    return new Response(JSON.stringify({ error: `unexpected request ${url}` }), { status: 400 })
  }) as typeof fetch
  return { fetchImpl, urls, authorizations }
}
