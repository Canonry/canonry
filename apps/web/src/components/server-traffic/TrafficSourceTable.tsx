import { Link, useNavigate } from '@tanstack/react-router'
import { ArrowRight } from 'lucide-react'
import type { TrafficSourceDetailDto } from '@canonry/canonry-api-client'

import { isEmbed } from '../../api.js'
import { likelyFakeAgentHitsNote } from '../../lib/agent-trust-copy.js'
import { shouldNavigateFromRowClick } from '../../lib/row-navigation.js'
import { toneFromTrafficSourceStatus } from '../../queries/server-traffic.js'
import { InfoTooltip } from '../shared/InfoTooltip.js'
import { ToneBadge } from '../shared/ToneBadge.js'

export const TRAFFIC_LABELS = {
  crawlerHits: 'Crawler hits',
  crawlerContentHits: 'Content crawls',
  crawlerInfraHits: 'Infrastructure crawls',
  aiUserFetchHits: 'AI user fetches',
  aiReferralLandedHits: 'AI referral sessions',
} as const

export const TRAFFIC_SOURCE_NAMES: Record<string, string> = {
  cloudflare: 'Cloudflare',
  vercel: 'Vercel',
  'cloud-run': 'Cloud Run',
  wordpress: 'WordPress',
  'generic-log': 'Access log',
} satisfies Record<TrafficSourceDetailDto['sourceType'], string>

const SOURCE_METRICS = ['crawlerContentHits', 'crawlerInfraHits', 'aiUserFetchHits', 'aiReferralLandedHits'] as const
const ACTIVITY_METRICS = ['crawlerHits', 'aiUserFetchHits', 'aiReferralLandedHits'] as const

export function trafficTimeAgo(iso: string | null): string {
  if (!iso) return 'never'
  const mins = Math.floor((Date.now() - new Date(iso).getTime()) / 60_000)
  if (mins < 1) return 'just now'
  if (mins < 60) return `${mins}m ago`
  const hours = Math.floor(mins / 60)
  if (hours < 24) return `${hours}h ago`
  return `${Math.floor(hours / 24)}d ago`
}

export function TrafficSourceTable({ projectName, sources, view }: {
  projectName: string
  sources: TrafficSourceDetailDto[]
  view: 'sources' | 'activity'
}) {
  const navigate = useNavigate()
  const metrics = view === 'sources' ? SOURCE_METRICS : ACTIVITY_METRICS
  const single = view === 'activity' && sources.length === 1
  const canOpen = view === 'sources' || !isEmbed()
  return (
    <div className={single ? '@container material-base px-4' : '@container'}>
      <table className="w-full text-label-14 @max-[54rem]:block">
        <caption className="sr-only">Server traffic sources for the last 24 hours</caption>
        <thead className={single ? 'sr-only' : 'text-label-13 text-secondary @max-[54rem]:sr-only'}>
          <tr>
            <th scope="col" className="py-2 text-left">Source</th>
            <th scope="col" className="py-2 pl-3 text-left">Status</th>
            {metrics.map(key => <th scope="col" key={key} className="py-2 pl-3 text-right">{TRAFFIC_LABELS[key]}</th>)}
            <th scope="col" className="py-2 pl-3 text-right">Last sync</th>
            {canOpen && <th scope="col"><span className="sr-only">Detail</span></th>}
          </tr>
        </thead>
        <tbody className="@max-[54rem]:block">
          {sources.map(source => (
            <tr key={source.id}
              className={`${single ? '' : 'border-t border-default'} @max-[54rem]:grid @max-[54rem]:grid-cols-[minmax(0,1fr)_auto] @max-[54rem]:items-center @max-[54rem]:gap-2 @max-[54rem]:py-3 ${canOpen ? 'cursor-pointer hover:bg-bg-elevated focus-within:bg-bg-elevated' : ''}`}
              onClick={event => {
                if (!canOpen || !shouldNavigateFromRowClick(event)) return
                void navigate({ to: '/traffic/$projectName/$sourceId', params: { projectName, sourceId: source.id } })
              }}
            >
              <td className="text-label-14-strong text-heading [overflow-wrap:anywhere] @min-[54rem]:py-3">
                {canOpen ? (
                  <Link to="/traffic/$projectName/$sourceId" params={{ projectName, sourceId: source.id }}
                    className="hover:underline focus-visible:underline">{source.displayName}</Link>
                ) : source.displayName}
              </td>
              <td className="@min-[54rem]:pl-3 @max-[54rem]:text-right">
                <ToneBadge tone={toneFromTrafficSourceStatus(source.status)}>{source.status}</ToneBadge>
                {view === 'sources' && source.lastError && (
                  <p className="mt-1 max-w-[18rem] text-copy-13 text-negative [overflow-wrap:anywhere] @max-[54rem]:max-w-32">{source.lastError}</p>
                )}
              </td>
              {metrics.map(key => (
                <td key={key} data-label={TRAFFIC_LABELS[key]}
                  className="text-right tabular-nums text-heading @min-[54rem]:pl-3 @max-[54rem]:col-span-2 @max-[54rem]:flex @max-[54rem]:items-center @max-[54rem]:justify-between @max-[54rem]:before:text-label-13 @max-[54rem]:before:text-secondary @max-[54rem]:before:content-[attr(data-label)]">
                  <span className={single ? 'inline-flex items-center gap-2' : 'inline-flex items-center gap-1'}>
                    {single && <span aria-hidden="true" className="hidden text-label-13 text-secondary @min-[54rem]:inline">{TRAFFIC_LABELS[key]}</span>}
                    {source.totals24h[key].toLocaleString('en-US')}
                    {key === 'crawlerContentHits' && <InfoTooltip text={`${source.totals24h.crawlerHits.toLocaleString('en-US')} total crawler hits, including infrastructure requests.`} />}
                    {key === 'aiUserFetchHits' && source.totals24h.aiUserFetchLikelyFakeHits > 0 && <InfoTooltip text={likelyFakeAgentHitsNote(source.totals24h.aiUserFetchLikelyFakeHits)} />}
                  </span>
                </td>
              ))}
              <td className="text-secondary @min-[54rem]:pl-3 @min-[54rem]:text-right">
                <span aria-hidden="true" className={single ? 'text-label-13' : 'text-label-13 @min-[54rem]:hidden'}>Last sync · </span>
                {trafficTimeAgo(source.lastSyncedAt)}
              </td>
              {canOpen && (
                <td className="text-right @min-[54rem]:pl-3">
                  <Link to="/traffic/$projectName/$sourceId" params={{ projectName, sourceId: source.id }}
                    className="inline-flex min-h-8 items-center gap-1 text-link hover:underline focus-visible:underline pointer-coarse:min-h-11">
                    View<span className="sr-only"> {source.displayName}</span>
                    <ArrowRight className="size-3.5" aria-hidden="true" />
                  </Link>
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
