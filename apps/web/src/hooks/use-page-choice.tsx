import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react'
import { useNavigate, useSearch } from '@tanstack/react-router'
import { isEmbed } from '../api.js'
import type { PeriodRange } from '../components/shared/PeriodMenu.js'

/**
 * What someone can pick on a project's pages, by its name in the address. The menu carries them from
 * page to page, so every page has its own names, except for the engine: AI Visibility and Competitors share that one.
 */
export const PAGE_CHOICES = [
  'measurementProvider', 'measurementModel',
  'visibilityPlace', 'visibilityPeriod', 'visibilityShow', 'visibilityPair', 'visibilityLines', 'visibilityList', 'visibilityQueries',
  'competitorsPeriod', 'competitorsShow', 'competitorsList',
  'activityList', 'activityPagesBy', 'activityShow',
  'trafficPeriod', 'trafficShow', 'trafficLines', 'trafficList',
  'conversionsReport', 'conversionsWindow', 'conversionsList', 'conversionsShow',
  'searchEngine', 'googlePeriod', 'googleShow', 'googlePair', 'googleRows', 'googleList', 'bingPeriod', 'bingReport', 'bingShow', 'bingPair', 'bingList', 'bingIndexList',
  'opportunitiesList',
  'readinessShow', 'readinessList', 'seoTracked', 'seoGapKind', 'seoRivals', 'seoMove',
  'localShow', 'localList', 'backlinksShow', 'backlinksList', 'historyList', 'historyPeriod',
] as const
export type PageChoiceName = (typeof PAGE_CHOICES)[number]

const PageChoicesContext = createContext<{
  kept: Readonly<Record<string, unknown>>
  keep: (name: PageChoiceName, value: string | undefined) => void
} | null>(null)

/** Keeps the choices of the pages inside it in the address. An embed's address belongs to the site around it, so there a choice lasts as long as the page. */
export function PageChoices({ children }: { children: ReactNode }) {
  const kept = useSearch({ strict: false }) as Record<string, unknown>
  const navigate = useNavigate()
  const keep = useCallback((name: PageChoiceName, value: string | undefined) => {
    void navigate({
      to: '.',
      search: (previous: Record<string, unknown>) => ({ ...previous, [name]: value }),
      hash: true,
      // Back leaves the page instead of undoing one choice after another, and the page stays where it is.
      replace: true,
      resetScroll: false,
      hashScrollIntoView: false,
    })
  }, [navigate])
  const choices = useMemo(() => isEmbed() ? null : { kept, keep }, [kept, keep])
  return <PageChoicesContext.Provider value={choices}>{children}</PageChoicesContext.Provider>
}

/**
 * A tab, a number on a chart or another choice that a reload, the browser's Back and a sent link
 * bring back. The page's normal choice stays out of the address, and one the page does not offer
 * reads as the normal one.
 */
export function usePageChoice<T extends string>(name: PageChoiceName, normal: T, options?: readonly T[]): [T, (next: T) => void] {
  const choices = useContext(PageChoicesContext)
  const [local, setLocal] = useState<string>()
  const kept = choices ? choices.kept[name] : local
  const keep = choices?.keep
  const choose = useCallback((next: T) => {
    const value = next === normal ? undefined : next
    if (keep) keep(name, value)
    else setLocal(value)
  }, [keep, name, normal])
  const offered = typeof kept === 'string' && kept !== '' && (!options || (options as readonly string[]).includes(kept))
  return [offered ? kept as T : normal, choose]
}

const DAY = '(\\d{4}-\\d{2}-\\d{2})'
const BOTH_DAYS = new RegExp(`^${DAY}_${DAY}$`)
const ONE_DAY = new RegExp(`^${DAY}?_${DAY}?$`)

function readRange(value: string, openEnded: boolean): PeriodRange | null {
  const days = (openEnded ? ONE_DAY : BOTH_DAYS).exec(value)
  if (!days || (!days[1] && !days[2]) || days.slice(1).some(day => day && Number.isNaN(Date.parse(day)))) return null
  const [, from = '', to = ''] = days
  return from && to && from > to ? null : { from, to }
}

/** The same for a period: one of the page's own, or two days. `openEnded` also takes a first or a last day alone. */
export function usePagePeriod<T extends string>(name: PageChoiceName, normal: T, presets: readonly T[], openEnded = false): {
  preset: T | null
  range: PeriodRange | null
  pick: (next: T | PeriodRange) => void
} {
  const [value, choose] = usePageChoice<string>(name, normal)
  const range = useMemo(() => readRange(value, openEnded), [value, openEnded])
  return {
    preset: range ? null : presets.find(preset => preset === value) ?? normal,
    range,
    pick: next => choose(typeof next === 'string' ? next : `${next.from}_${next.to}`),
  }
}
