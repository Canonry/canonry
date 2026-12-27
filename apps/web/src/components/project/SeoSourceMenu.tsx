import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import {
  SEO_PROJECT_MARKET_KEY,
  SeoCapabilities,
  SeoDevices,
  SeoScopeKinds,
  SeoSearchTexts,
  seoProfileForConnection,
  type SeoCapability,
  type SeoContext,
  type SeoOverview,
  type SeoProfile,
  type SeoProfileInput,
} from '@canonry/canonry-contracts'
import {
  getApiV1ProjectsByNameSeoOverviewOptions,
  putApiV1ProjectsByNameSeoProfilesByIdMutation,
} from '@canonry/canonry-api-client/react-query'
import { heyClient } from '../../api.js'
import { extractErrorMessage } from '../../lib/extract-error-message.js'
import { formatSweepDay } from '../../lib/format-helpers.js'
import { seoReportNames } from '../../lib/seo-report-names.js'
import { addToast } from '../../lib/toast-store.js'
import { invalidateProjectQueryDomain } from '../../queries/query-invalidation.js'
import { ActionMenu, type ActionMenuItem } from '../shared/ActionMenu.js'
import { supportedReports } from './RankingsSetup.js'
import { useMoveSeoProfile } from './SeoReportSources.js'

type SeoConnection = SeoContext['connections'][number]

/** What picking a source does: open its saved settings, move these settings to it, or save tracked queries on it. */
export type SeoSourceChoice =
  | { kind: 'open'; key: string; label: string; reports: readonly SeoCapability[]; profile: SeoProfile }
  | { kind: 'switch'; key: string; label: string; reports: readonly SeoCapability[]; connection: SeoConnection }
  | { kind: 'track'; key: string; label: string; reports: readonly SeoCapability[]; connection: SeoConnection }

/** The account's name. An install that lists no accounts can only name the saved settings. */
export function seoSourceLabel(context: SeoContext, profile: SeoProfile): string {
  return context.connections.find(connection => connection.id === profile.connectionId)?.label
    ?? (context.connections.length === 0 ? profile.name : 'Removed source')
}

const TRACKED: readonly SeoCapability[] = [SeoCapabilities['market-rankings']]

/**
 * The sources this page can read, each once. A source with settings for this site opens them. Another one
 * is offered to somebody who may save, when it can supply every report these settings ask for, or else the
 * positions of the tracked queries. A source that can do neither is left out.
 */
export function seoSourceChoices({ profile, siteProfiles, context, canSave }: {
  profile: SeoProfile
  siteProfiles: readonly SeoProfile[]
  context: SeoContext
  canSave: boolean
}): SeoSourceChoice[] {
  const opened: SeoSourceChoice[] = siteProfiles.map(saved => ({
    kind: 'open', key: `profile:${saved.id}`, label: seoSourceLabel(context, saved), reports: saved.capabilities, profile: saved,
  }))
  if (!canSave) return opened
  const scope = context.scopes.find(item => item.kind === profile.scope.kind && item.key === (profile.scope.key ?? null))
  const used = new Set(siteProfiles.map(saved => saved.connectionId))
  const offered = context.connections.filter(connection => !used.has(connection.id)).flatMap((connection): SeoSourceChoice[] => {
    const supported = supportedReports(connection, scope)
    if (profile.capabilities.every(report => supported.includes(report)) && seoProfileForConnection(profile, connection)) {
      return [{ kind: 'switch', key: `connection:${connection.id}`, label: connection.label, reports: profile.capabilities, connection }]
    }
    return profile.scope.kind === SeoScopeKinds.project && supported.includes(SeoCapabilities['market-rankings'])
      ? [{ kind: 'track', key: `connection:${connection.id}`, label: connection.label, reports: TRACKED, connection }]
      : []
  })
  return [...opened, ...offered]
}

/** Settings that read the project's tracked queries from a source, from the country these ones use. */
export function trackedQueriesProfile(profile: SeoProfile, connection: SeoConnection): SeoProfileInput {
  const country = connection.locations?.find(location => location.code === profile.locationCode)?.label
  return {
    name: 'Tracked queries',
    connectionId: connection.id,
    capabilities: [...TRACKED],
    targets: profile.targets.slice(0, 1),
    keywords: [],
    locationCode: profile.locationCode,
    languageCode: profile.languageCode,
    limit: profile.limit,
    scope: profile.scope,
    rankings: {
      locations: country ? [{ key: SEO_PROJECT_MARKET_KEY, locationCode: profile.locationCode, label: country }] : [],
      depth: Math.min(30, connection.maxRankingDepth ?? 30),
      device: SeoDevices.desktop,
      searchText: SeoSearchTexts.query,
    },
  }
}

/** What the reader gives up when the account reads fewer results for each tracked query. */
function shorterDepth(profile: SeoProfile, connection: SeoConnection): string {
  const depth = seoProfileForConnection(profile, connection)?.rankings?.depth
  return depth !== undefined && profile.rankings && depth < profile.rankings.depth
    ? `Checks the first ${depth} results instead of ${profile.rankings.depth}. ` : ''
}

/** Which account the page reads from. Picking another one never starts a paid update. */
export function SeoSourceMenu({ projectName, profile, siteProfiles, context, canSave, onOpenProfile }: {
  projectName: string
  profile: SeoProfile
  siteProfiles: readonly SeoProfile[]
  context: SeoContext
  canSave: boolean
  onOpenProfile: (profileId: string) => void
}) {
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const { move, moving, error: moveError } = useMoveSeoProfile(projectName)
  const [failure, setFailure] = useState<string | null>(null)
  const save = useMutation({ ...putApiV1ProjectsByNameSeoProfilesByIdMutation({ client: heyClient }), meta: { skipGlobalErrorToast: true } })
  const choices = seoSourceChoices({ profile, siteProfiles, context, canSave })
  if (choices.length < 2 && !canSave) return null

  const pick = async (choice: SeoSourceChoice) => {
    setFailure(null)
    if (choice.kind === 'open') {
      if (choice.profile.id !== profile.id) onOpenProfile(choice.profile.id)
      return
    }
    if (choice.kind === 'switch') {
      await move(profile, choice.connection)
      return
    }
    try {
      const saved = await save.mutateAsync({
        path: { name: projectName, id: `tracked-${choice.connection.id}`.slice(0, 100) },
        body: { expectedRevision: 0, profile: trackedQueriesProfile(profile, choice.connection) },
      })
      await invalidateProjectQueryDomain(queryClient, 'seo', { projectName })
      addToast({ tone: 'positive', title: `Tracked queries now come from ${choice.label}`, detail: 'Nothing was charged. The first results come with the next update.' })
      onOpenProfile(saved.id)
    } catch (cause) {
      setFailure(extractErrorMessage(cause))
    }
  }

  const label = seoSourceLabel(context, profile)
  const busy = save.isPending || moving
  const problem = failure ?? moveError
  const twice = (choice: SeoSourceChoice) => choice.kind === 'open' && choices.some(other => other !== choice && other.kind === 'open'
    && other.label === choice.label && other.reports.join() === choice.reports.join())
  const items: ActionMenuItem[] = choices.map(choice => ({
    key: choice.key,
    label: choice.label,
    description: `${choice.kind === 'open' && twice(choice) ? `${choice.profile.name}: ` : ''}${seoReportNames(choice.reports).join(', ')}${choice.kind === 'open' ? '' : `. ${choice.kind === 'switch' ? shorterDepth(profile, choice.connection) : ''}Not in use yet`}`,
    selected: choice.kind === 'open' && choice.profile.id === profile.id,
    disabled: busy,
    onSelect: () => { void pick(choice) },
  }))
  if (canSave) {
    items.push({ key: 'add', label: 'Add a source', description: 'In Settings', section: ' ', onSelect: () => { void navigate({ to: '/settings' }) } })
  }

  return (
    <>
      <ActionMenu
        label={<><span className="font-normal text-secondary">Source</span> {label}</>}
        menuLabel="Source"
        align="right"
        disabled={busy}
        items={items}
        menuClassName="max-w-[min(420px,calc(100vw-2rem))]"
      />
      {problem && <p role="alert" className="basis-full text-copy-14 text-negative">{problem}</p>}
    </>
  )
}

const SAVED_COUNTS: readonly { report: string; view: string; noun: readonly [string, string]; capability: SeoCapability; count: (overview: SeoOverview) => number }[] = [
  { report: 'Searches you rank for', view: 'searches', noun: ['search', 'searches'], capability: SeoCapabilities['ranked-keywords'], count: overview => overview.rankedKeywordCount },
  { report: 'Tracked queries', view: 'tracked', noun: ['position', 'positions'], capability: SeoCapabilities['market-rankings'], count: overview => overview.marketRankingCount },
  { report: 'Search demand', view: 'demand', noun: ['search', 'searches'], capability: SeoCapabilities['keyword-metrics'], count: overview => overview.keywordMetricsCount },
  { report: 'Gaps', view: 'gaps', noun: ['search', 'searches'], capability: SeoCapabilities['keyword-gaps'], count: overview => overview.keywordGapCount },
  { report: 'Search competitors', view: 'rivals', noun: ['site', 'sites'], capability: SeoCapabilities['competitor-discovery'], count: overview => overview.competitorCount },
]

const INTEGER = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 })

/** Reports that these settings leave out and another saved source of the same site has. */
export function OtherSourceReports({ projectName, profile, other, label, onOpen }: {
  projectName: string
  profile: SeoProfile
  other: SeoProfile
  label: string
  onOpen: (profileId: string, view: string) => void
}) {
  const overview = useQuery(getApiV1ProjectsByNameSeoOverviewOptions({ client: heyClient, path: { name: projectName }, query: { profileId: other.id } }))
  const data = overview.data
  if (!data) return null
  const rows = SAVED_COUNTS.filter(row => !profile.capabilities.includes(row.capability) && row.count(data) > 0)
  if (rows.length === 0) return null
  const day = data.evidenceRun?.finishedAt ? formatSweepDay(data.evidenceRun.finishedAt) : null
  const headingId = `other-source-${other.id}`
  return (
    <section aria-labelledby={headingId}>
      <h2 id={headingId} className="text-heading-18 text-primary">Also saved from {label}</h2>
      <p className="mt-1 mb-3 text-copy-14 text-secondary">The source on this page does not have these reports</p>
      <ul className="border-t border-(--line-control)">
        {rows.map(row => {
          const count = row.count(data)
          return (
            <li key={row.view} className="flex min-h-12 flex-wrap items-center gap-x-6 gap-y-1 border-b border-(--line-row) py-2 text-copy-15">
              <span className="min-w-0 flex-1 font-medium text-primary">{row.report}</span>
              <span className="text-copy-14 text-secondary tabular-nums">{INTEGER.format(count)} {row.noun[count === 1 ? 0 : 1]}{day ? `, ${day}` : ''}</span>
              <button
                type="button"
                aria-label={`Open ${row.report} from ${label}`}
                onClick={() => onOpen(other.id, row.view)}
                className="text-copy-14 text-(--you) hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you) pointer-coarse:min-h-11"
              >
                Open
              </button>
            </li>
          )
        })}
      </ul>
    </section>
  )
}
