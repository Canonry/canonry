import { Fragment, useId, useMemo, useState, type ReactNode } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { ChevronRight } from 'lucide-react'
import {
  QueryClasses,
  SeoCapabilities,
  SeoRankedKeywordBands,
  SeoRankedKeywordSorts,
  SeoScopeKinds,
  WinnabilityClasses,
  type ContentTargetDismissalDto,
  type ContentTargetRowDto,
  type SeoRankedKeyword,
} from '@canonry/canonry-contracts'
import {
  deleteApiV1ProjectsByNameContentDismissalsByTargetRefMutation,
  getApiV1ProjectsByNameAgentReadinessOptions,
  getApiV1ProjectsByNameContentDismissalsOptions,
  getApiV1ProjectsByNameContentRecommendationsByTargetRefBriefOptions,
  getApiV1ProjectsByNameContentTargetsOptions,
  getApiV1ProjectsByNameSeoOverviewOptions,
  getApiV1ProjectsByNameSeoProfilesOptions,
  getApiV1ProjectsByNameSeoRankedKeywordsOptions,
  postApiV1ProjectsByNameContentDismissalsMutation,
  postApiV1ProjectsByNameContentRecommendationsByTargetRefBriefMutation,
} from '@canonry/canonry-api-client/react-query'
import { heyClient, isEmbed, isPublicDemo } from '../../api.js'
import { useAccount } from '../../contexts/account-context.js'
import { usePageChoice } from '../../hooks/use-page-choice.js'
import { extractApiErrorInfo, extractErrorMessage } from '../../lib/extract-error-message.js'
import { formatSweepDay } from '../../lib/format-helpers.js'
import { CONTENT_ACTION_WORDS, contentTargetEvidence, contentTargetReasons, leadingTarget, readinessFixes } from '../../lib/opportunities.js'
import { safeExternalUrl } from '../../lib/safe-url.js'
import { byFullestProfile } from '../../lib/seo-profiles.js'
import { addToast } from '../../lib/toast-store.js'
import { cn } from '../../lib/utils.js'
import { CountTabs, type CountTab } from '../shared/CountTabs.js'
import { DataTableSearch, matchesSearch, MiddleTruncatedText, ShowMoreRows } from '../shared/DataTableControls.js'
import { EmptyState } from '../shared/EmptyState.js'
import { PHONE_ROW, PHONE_ROW_ARROW, PHONE_ROW_FACT, PHONE_ROW_NAME, PHONE_ROW_NAME_BESIDE_ARROW } from '../shared/phone-rows.js'
import { Button } from '../ui/button.js'
import { PageHead } from './page-head.js'
import { ReadinessFixesTable } from './ReadinessFixes.js'

const INTEGER = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 })
const FIRST_ROWS = 10
/** The API's own page limit. Beyond it the SEO page has the whole list. */
const GOOGLE_ROWS = 100
const LISTS = ['answers', 'google', 'site', 'done'] as const
type OpportunityList = (typeof LISTS)[number]

const HEAD_ROW = 'h-11 border-b border-(--line-control) text-copy-14 text-secondary'
const BODY_ROW = 'md:h-12 border-b border-(--line-row)'
const TABLE = 'w-full border-collapse text-left text-copy-15 wrap-anywhere max-md:block'
const LINK = 'text-copy-14 text-(--you) hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you)'

function pathOf(url: string): string {
  try {
    return new URL(url).pathname || '/'
  } catch {
    return url
  }
}

function LeadCard({ source, title, children, link }: { source: string; title: string; children: ReactNode; link: ReactNode }) {
  return (
    <li className="flex min-w-0 flex-col gap-2 rounded-2xl bg-(--card) p-6">
      <p className="text-copy-14 text-secondary">{source}</p>
      <h2 className="text-heading-18 text-pretty text-primary wrap-anywhere">{title}</h2>
      <p className="text-copy-15 text-secondary">{children}</p>
      <div className="mt-auto pt-1">{link}</div>
    </li>
  )
}

/** The one list a failed or still loading read stands for says so. The others stay usable. */
function ListNote({ error, retry, children }: { error?: unknown; retry?: () => void; children?: ReactNode }) {
  if (!error) return <p className="border-t border-(--line-control) py-8 text-copy-14 text-secondary">{children}</p>
  return (
    <div role="alert" className="flex flex-wrap items-center justify-between gap-3 border-t border-(--line-control) py-4 text-copy-14 text-negative">
      <p>Could not load this list: {extractErrorMessage(error)}</p>
      {retry && <Button type="button" variant="outline" size="sm" onClick={retry}>Try again</Button>}
    </div>
  )
}

export function OpportunitiesSection({ projectName, projectDomain }: { projectName: string; projectDomain?: string | null }) {
  const { canWrite, isAdmin } = useAccount()
  const editable = canWrite && !isPublicDemo() && !isEmbed()
  const path = { name: projectName }
  const listId = useId()
  const [requested, setRequested] = usePageChoice<OpportunityList | ''>('opportunitiesList', '')
  const [query, setQuery] = useState('')
  const [limit, setLimit] = useState(FIRST_ROWS)

  const targets = useQuery(getApiV1ProjectsByNameContentTargetsOptions({ client: heyClient, path }))
  const done = useQuery(getApiV1ProjectsByNameContentDismissalsOptions({ client: heyClient, path }))
  const readiness = useQuery(getApiV1ProjectsByNameAgentReadinessOptions({ client: heyClient, path }))
  const profiles = useQuery(getApiV1ProjectsByNameSeoProfilesOptions({ client: heyClient, path }))
  const profile = useMemo(() => profiles.data?.profiles
    // A project that measures only its Properties or markets has no settings for the whole of it.
    .filter(item => item.capabilities.includes(SeoCapabilities['ranked-keywords']))
    .sort(byFullestProfile)[0], [profiles.data?.profiles])
  const seo = useQuery({
    ...getApiV1ProjectsByNameSeoOverviewOptions({ client: heyClient, path, query: { profileId: profile?.id ?? '' } }),
    enabled: Boolean(profile),
  })
  const runId = seo.data?.evidenceRunId
  const google = useQuery({
    ...getApiV1ProjectsByNameSeoRankedKeywordsOptions({
      client: heyClient, path,
      query: { profileId: profile?.id ?? '', runId: runId ?? undefined, band: SeoRankedKeywordBands['11-20'], sort: SeoRankedKeywordSorts['-volume'], limit: GOOGLE_ROWS, offset: 0 },
    }),
    enabled: Boolean(profile && runId),
  })

  const answerRows = targets.data?.targets ?? []
  const googleRows = google.data?.items ?? []
  const googleTotal = google.data?.total ?? 0
  const siteRows = useMemo(() => readiness.data?.hasData ? readinessFixes(readiness.data) : [], [readiness.data])
  const doneRows = done.data?.dismissals ?? []
  const googleRead = google.error ? google : seo.error ? seo : profiles
  const googleError = google.error ?? seo.error ?? profiles.error

  const googlePending = profiles.isPending || (Boolean(profile) && seo.isPending) || (Boolean(runId) && google.isPending)

  // A list still loading keeps its tab, so the open one does not change under the reader when a slower one arrives.
  const lists: { tab: CountTab<OpportunityList>; shown: boolean }[] = [
    { tab: { key: 'answers', label: 'AI answers', count: targets.data && answerRows.length }, shown: targets.isPending || answerRows.length > 0 || Boolean(targets.error) },
    { tab: { key: 'google', label: 'Google', count: google.data && googleTotal }, shown: googlePending || googleTotal > 0 || Boolean(googleError) },
    { tab: { key: 'site', label: 'Your site', count: readiness.data && siteRows.length }, shown: readiness.isPending || siteRows.length > 0 || Boolean(readiness.error) },
    { tab: { key: 'done', label: 'Done', count: done.data && doneRows.length }, shown: done.isPending || doneRows.length > 0 || Boolean(done.error) },
  ]
  const tabs = lists.filter(list => list.shown).map(list => list.tab)
  const active = tabs.find(tab => tab.key === requested)?.key ?? tabs[0]?.key
  const pending = active === 'answers' ? targets.isPending : active === 'google' ? googlePending : active === 'site' ? readiness.isPending : done.isPending

  const choose = (next: OpportunityList) => {
    setRequested(next)
    setQuery('')
    setLimit(FIRST_ROWS)
  }

  const checkedAt = answerRows.length > 0 ? targets.data?.contextMetrics.runTimestamp : undefined
  const rankedAt = googleTotal > 0 ? seo.data?.evidenceRun?.finishedAt : undefined
  const scannedAt = siteRows.length > 0 ? readiness.data?.auditedAt : undefined
  const head = (
    <PageHead
      line={[
        projectDomain,
        checkedAt && `AI check ${formatSweepDay(checkedAt)}`,
        rankedAt && `Rankings ${formatSweepDay(rankedAt)}${profile && profile.scope.kind !== SeoScopeKinds.project ? `, ${profile.name}` : ''}`,
        scannedAt && `Agent Readiness ${formatSweepDay(scannedAt)}`,
      ]}
    />
  )

  if (!active) {
    return (
      <section aria-label="Opportunities" className="min-w-0 space-y-6">
        {head}
        <EmptyState title="No opportunities yet">
          This page lists what to do next: queries where AI answers could cite you more often, searches just off Google’s first page, and fixes for your site. It fills in after an AI Visibility check, a search data update or an Agent Readiness audit scan.
        </EmptyState>
      </section>
    )
  }

  const lead = leadingTarget(answerRows)
  const near = googleRows[0]
  const nearUrl = near?.url ? safeExternalUrl(near.url) : null
  const fix = siteRows[0]
  const more = { limit, onMore: () => setLimit(limit + 100), onFewer: () => setLimit(FIRST_ROWS) }

  return (
    <section aria-label="Opportunities" className="min-w-0 space-y-14">
      {head}
      {(lead || near || fix) && (
        <ul className="grid grid-cols-1 gap-4 md:auto-cols-fr md:grid-flow-col md:grid-cols-none">
          {lead && (
            <LeadCard
              source="AI answers"
              title={CONTENT_ACTION_WORDS[lead.action].lead(lead.query)}
              link={<button type="button" className={LINK} onClick={() => choose('answers')}>See all {INTEGER.format(answerRows.length)}</button>}
            >
              {contentTargetEvidence(lead)}
            </LeadCard>
          )}
          {near && near.rankOrganic !== null && (
            <LeadCard
              source="Google"
              title={`Lift “${near.keyword}” onto the first page`}
              link={nearUrl
                ? <a href={nearUrl} target="_blank" rel="noopener noreferrer" className={LINK}>Open the page</a>
                : <button type="button" className={LINK} onClick={() => choose('google')}>See all {INTEGER.format(googleTotal)}</button>}
            >
              You are at position {INTEGER.format(near.rankOrganic)}{near.searchVolume === null ? '.' : ` for a search made ${INTEGER.format(near.searchVolume)} times a month.`}
            </LeadCard>
          )}
          {fix && (
            <LeadCard
              source="Your site"
              title={fix.pages === null ? `Improve ${fix.name}` : `Improve ${fix.name} on ${INTEGER.format(fix.pages)} ${fix.pages === 1 ? 'page' : 'pages'}`}
              link={(
                <Link to="/projects/$projectName/agent-readiness" params={{ projectName }} search={previous => ({ ...previous, readinessList: 'checks' })} className={LINK}>
                  See the pages
                </Link>
              )}
            >
              {fix.points === null ? fix.action ?? 'It affects more pages than any other check.' : `Worth the most in the scan, about ${fix.points.toLocaleString('en-US')} points of the site score.`}
            </LeadCard>
          )}
        </ul>
      )}

      <div>
        <div className="mb-4 flex flex-wrap items-center gap-4">
          <CountTabs id={listId} label="Opportunities by source" tabs={tabs} value={active} onChange={choose} menuOnPhone />
          <DataTableSearch
            value={query}
            onChange={value => { setQuery(value); setLimit(FIRST_ROWS) }}
            label={active === 'site' ? 'Find a check' : active === 'google' ? 'Find a search' : 'Find a query'}
            placeholder={active === 'site' ? 'Find a check' : active === 'google' ? 'Find a search' : 'Find a query'}
            className="sm:ml-auto"
          />
        </div>
        <div id={`${listId}-panel`} role="tabpanel" aria-labelledby={`${listId}-${active}`} aria-busy={pending}>
          {pending && <ListNote>Loading…</ListNote>}
          {!pending && active === 'answers' && (targets.error
            ? <ListNote error={targets.error} retry={() => { void targets.refetch() }} />
            : <AnswerList projectName={projectName} rows={answerRows.filter(row => matchesSearch(row.query, query))} editable={editable} canBrief={editable && isAdmin} {...more} />)}
          {!pending && active === 'google' && (googleError
            ? <ListNote error={googleError} retry={() => { void googleRead.refetch() }} />
            : (
                <GoogleList
                  rows={googleRows.filter(row => matchesSearch(row.keyword, query))}
                  note={googleTotal > googleRows.length && (
                    <Link to="/projects/$projectName/seo-data" params={{ projectName }} search={previous => ({ ...previous, seoProfileId: profile?.id, seoView: 'searches', seoBand: SeoRankedKeywordBands['11-20'] })} className={LINK}>
                      The {INTEGER.format(googleRows.length)} most searched of {INTEGER.format(googleTotal)}. See all in SEO
                    </Link>
                  )}
                  {...more}
                />
              ))}
          {!pending && active === 'site' && (readiness.error
            ? <ListNote error={readiness.error} retry={() => { void readiness.refetch() }} />
            : <SiteList rows={siteRows.filter(row => matchesSearch(`${row.name} ${row.action ?? ''}`, query))} {...more} />)}
          {!pending && active === 'done' && (done.error
            ? <ListNote error={done.error} retry={() => { void done.refetch() }} />
            : <DoneList projectName={projectName} rows={doneRows.filter(row => matchesSearch(row.query ?? row.targetRef, query))} editable={editable} {...more} />)}
        </div>
      </div>
    </section>
  )
}

interface Paging {
  limit: number
  onMore: () => void
  onFewer: () => void
}

function More({ total, limit, onMore, onFewer, itemLabel, note }: Paging & { total: number; itemLabel: string; note?: ReactNode }) {
  return <ShowMoreRows visibleCount={Math.min(limit, total)} totalCount={total} itemLabel={itemLabel} initialLimit={FIRST_ROWS} onShowMore={onMore} onShowFewer={onFewer} note={note || undefined} />
}

function AnswerList({ projectName, rows, editable, canBrief, ...paging }: Paging & { projectName: string; rows: readonly ContentTargetRowDto[]; editable: boolean; canBrief: boolean }) {
  const [open, setOpen] = useState<string | null>(null)
  if (rows.length === 0) return <ListNote>No matching queries</ListNote>
  return (
    <>
      <table aria-label="AI answers" className={TABLE}>
        <thead className="max-md:sr-only">
          <tr className={HEAD_ROW}>
            <th scope="col" className="pr-4 font-normal">Query</th>
            <th scope="col" className="w-[180px] pr-4 font-normal">What to do</th>
            <th scope="col" className="w-[170px] pr-4 font-normal">Answers that cite you</th>
            <th scope="col" className="w-[220px] pr-4 font-normal">Cited instead</th>
            <th scope="col" className="w-[190px] pr-4 font-normal">Your page</th>
            <th scope="col" className="w-10"><span className="sr-only">Details</span></th>
          </tr>
        </thead>
        <tbody className="max-md:block">
          {rows.slice(0, paging.limit).map(row => {
            const isOpen = open === row.targetRef
            const toggle = () => setOpen(isOpen ? null : row.targetRef)
            const rival = row.mostCitedCompetitor
            return (
              <Fragment key={row.targetRef}>
                <tr className={cn(BODY_ROW, PHONE_ROW, isOpen && 'border-b-0')}>
                  <td className={cn('py-3 pr-4 font-medium text-primary', PHONE_ROW_NAME_BESIDE_ARROW)}>
                    <button type="button" aria-expanded={isOpen} onClick={toggle} className="text-left hover:text-link focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you)">{row.query}</button>
                    {row.queryClass === QueryClasses.branded && <span className="ml-2 text-copy-14 font-normal text-secondary">Branded</span>}
                  </td>
                  <td className={cn('py-3 pr-4 text-primary', PHONE_ROW_FACT)}>{CONTENT_ACTION_WORDS[row.action].short}</td>
                  <td className={cn('py-3 pr-4 tabular-nums text-primary', PHONE_ROW_FACT)}>
                    {row.citationAnswers
                      ? <><span className="md:hidden text-secondary">Cited in </span>{INTEGER.format(row.citationAnswers.citing)} <span className="text-secondary">of {INTEGER.format(row.citationAnswers.checked)}<span className="md:hidden"> answers</span></span></>
                      : <span className="text-copy-14 text-secondary">No sources read</span>}
                  </td>
                  <td className={cn('py-3 pr-4 text-primary', PHONE_ROW_FACT)}>
                    {rival
                      ? <span title={rival.domain}>{rival.name ?? rival.domain} <span className="text-secondary tabular-nums"><span className="md:hidden">cited in </span>{INTEGER.format(rival.answers)} {rival.answers === 1 ? 'answer' : 'answers'}</span></span>
                      : <span className="text-copy-14 text-secondary max-md:hidden">None recorded</span>}
                  </td>
                  <td className={cn('py-3 pr-4 text-copy-14 text-secondary', PHONE_ROW_FACT)}>
                    {row.ourBestPage ? <MiddleTruncatedText value={pathOf(row.ourBestPage.url)} headLength={14} tailLength={8} title={row.ourBestPage.url} /> : <span className="max-md:hidden">None matched</span>}
                  </td>
                  <td className={cn('py-3 text-right', PHONE_ROW_ARROW)}>
                    <button
                      type="button"
                      aria-expanded={isOpen}
                      aria-label={`${isOpen ? 'Hide' : 'Show'} details for ${row.query}`}
                      onClick={toggle}
                      className="inline-flex size-8 items-center justify-center rounded-lg text-secondary transition-colors hover:bg-(--picked) hover:text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you) pointer-coarse:min-h-11 pointer-coarse:min-w-11"
                    >
                      <ChevronRight aria-hidden="true" className={cn('size-4 transition-transform duration-150', isOpen && 'rotate-90 text-primary')} />
                    </button>
                  </td>
                </tr>
                {isOpen && (
                  <tr className="border-b border-(--line-row) max-md:block">
                    <td colSpan={6} className="pb-4 max-md:block">
                      <AnswerDetail projectName={projectName} row={row} editable={editable} canBrief={canBrief} />
                    </td>
                  </tr>
                )}
              </Fragment>
            )
          })}
        </tbody>
      </table>
      <More {...paging} total={rows.length} itemLabel="queries" />
    </>
  )
}

function AnswerDetail({ projectName, row, editable, canBrief }: { projectName: string; row: ContentTargetRowDto; editable: boolean; canBrief: boolean }) {
  const path = { name: projectName, targetRef: row.targetRef }
  const worthIt = row.winnabilityClass === WinnabilityClasses.ownable
  const savedOptions = getApiV1ProjectsByNameContentRecommendationsByTargetRefBriefOptions({ client: heyClient, path })
  // Most rows have no brief, and the server answers that with a 404.
  const saved = useQuery({ ...savedOptions, enabled: worthIt, retry: false, meta: { skipGlobalErrorToast: true } })
  const write = useMutation({ ...postApiV1ProjectsByNameContentRecommendationsByTargetRefBriefMutation({ client: heyClient }), meta: { skipGlobalErrorToast: true } })
  const dismiss = useMutation({ ...postApiV1ProjectsByNameContentDismissalsMutation({ client: heyClient }), meta: { skipGlobalErrorToast: true } })
  const brief = write.data?.brief ?? saved.data?.brief
  const failedRead = saved.error && extractApiErrorInfo(saved.error).code !== 'NOT_FOUND' ? saved.error : null
  const problem = write.error ?? dismiss.error ?? failedRead

  return (
    <div className="flex flex-col gap-5 rounded-2xl bg-(--card) p-6">
      <div className="flex flex-wrap items-end justify-between gap-x-10 gap-y-5">
        <div className="min-w-0 max-w-[640px] flex-1 basis-[320px]">
          <h3 className="mb-1.5 text-copy-14 text-secondary">Why this one</h3>
          <p className="text-copy-15 text-primary">{contentTargetReasons(row).join(' ')}</p>
        </div>
        {(editable || canBrief) && (
          <div className="flex flex-wrap gap-3">
            {editable && (
              <Button
                type="button"
                variant="outline"
                disabled={dismiss.isPending}
                onClick={() => dismiss.mutate({ path: { name: projectName }, body: { targetRef: row.targetRef } }, {
                  onSuccess: () => addToast({ tone: 'positive', title: 'Marked as done', detail: `“${row.query}” is under Done, where you can put it back.` }),
                })}
              >
                Mark as done
              </Button>
            )}
            {canBrief && worthIt && !brief && (
              <Button type="button" disabled={write.isPending || saved.isLoading} onClick={() => write.mutate({ path, body: {} })}>
                {write.isPending ? 'Writing the brief…' : 'Write a brief'}
              </Button>
            )}
          </div>
        )}
      </div>
      {canBrief && worthIt && !brief && <p className="text-copy-14 text-secondary">A brief sends one request to your AI provider and is saved here.</p>}
      {problem && <p role="alert" className="text-copy-14 text-negative">{extractErrorMessage(problem)}</p>}
      {brief && (
        <dl className="grid gap-x-10 gap-y-4 border-t border-(--line-row) pt-5 md:grid-cols-3">
          {([['Angle', brief.angle], ['Why you can win it', brief.whyWinnable], ['Structured data to add', brief.schemaHookup]] as const).map(([term, text]) => (
            <div key={term} className="min-w-0">
              <dt className="mb-1 text-copy-14 text-secondary">{term}</dt>
              <dd className="text-copy-15 text-primary wrap-anywhere">{text}</dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  )
}

function GoogleList({ rows, note, ...paging }: Paging & { rows: readonly SeoRankedKeyword[]; note?: ReactNode }) {
  if (rows.length === 0) return <ListNote>No matching searches</ListNote>
  return (
    <>
      <table aria-label="Google" className={TABLE}>
        <thead className="max-md:sr-only">
          <tr className={HEAD_ROW}>
            <th scope="col" className="pr-4 font-normal">Search</th>
            <th scope="col" className="w-[110px] pr-4 font-normal">Position</th>
            <th scope="col" className="w-[160px] pr-4 font-normal">Searches a month</th>
            <th scope="col" className="w-[38%] font-normal">Page to improve</th>
          </tr>
        </thead>
        <tbody className="max-md:block">
          {rows.slice(0, paging.limit).map(row => {
            const href = row.url ? safeExternalUrl(row.url) : null
            return (
              <tr key={row.keyword} className={cn(BODY_ROW, PHONE_ROW)}>
                <td className={cn('py-3 pr-4 font-medium text-primary', PHONE_ROW_NAME)}>{row.keyword}</td>
                <td className={cn('py-3 pr-4 tabular-nums text-primary', PHONE_ROW_FACT)}><span className="md:hidden text-secondary">Position </span>{row.rankOrganic}</td>
                <td className={cn('py-3 pr-4 tabular-nums text-primary', PHONE_ROW_FACT)}>
                  {row.searchVolume === null ? <span className="text-copy-14 text-secondary">Not known</span> : INTEGER.format(row.searchVolume)}
                  {row.searchVolume !== null && <span className="md:hidden text-secondary"> a month</span>}
                </td>
                <td className={cn('py-3 text-copy-14', PHONE_ROW_FACT)}>
                  {href
                    ? <a href={href} target="_blank" rel="noopener noreferrer" className={LINK}><MiddleTruncatedText value={pathOf(href)} headLength={30} tailLength={14} title={href} /></a>
                    : <span className="text-secondary">Not supplied</span>}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
      <More {...paging} total={rows.length} itemLabel="searches" note={note} />
    </>
  )
}

function SiteList({ rows, ...paging }: Paging & { rows: ReturnType<typeof readinessFixes> }) {
  if (rows.length === 0) return <ListNote>No matching checks</ListNote>
  return (
    <>
      <ReadinessFixesTable label="Your site" fixes={rows.slice(0, paging.limit)} />
      <More {...paging} total={rows.length} itemLabel="checks" />
    </>
  )
}

function DoneList({ projectName, rows, editable, ...paging }: Paging & { projectName: string; rows: readonly ContentTargetDismissalDto[]; editable: boolean }) {
  const restore = useMutation({ ...deleteApiV1ProjectsByNameContentDismissalsByTargetRefMutation({ client: heyClient }), meta: { skipGlobalErrorToast: true } })
  if (rows.length === 0) return <ListNote>No matching queries</ListNote>
  // The newest first: that is the one someone wants back.
  const newest = [...rows].sort((a, b) => b.dismissedAt.localeCompare(a.dismissedAt))
  return (
    <>
      {restore.error && <p role="alert" className="mb-3 text-copy-14 text-negative">Could not put it back: {extractErrorMessage(restore.error)}</p>}
      <table aria-label="Done" className={TABLE}>
        <thead className="max-md:sr-only">
          <tr className={HEAD_ROW}>
            <th scope="col" className="pr-4 font-normal">Query</th>
            <th scope="col" className="w-[200px] pr-4 font-normal">What was done</th>
            <th scope="col" className="w-[140px] pr-4 font-normal">Marked</th>
            {editable && <th scope="col" className="w-[100px]"><span className="sr-only">Put back</span></th>}
          </tr>
        </thead>
        <tbody className="max-md:block">
          {newest.slice(0, paging.limit).map(row => (
            <tr key={row.targetRef} className={cn(BODY_ROW, PHONE_ROW)}>
              <td className={cn('py-3 pr-4 text-primary', PHONE_ROW_NAME)}>
                {row.query ? <span className="font-medium">{row.query}</span> : <span className="text-secondary">A query you no longer track</span>}
                {row.note && <span className="mt-0.5 block text-copy-14 text-secondary">{row.note}</span>}
              </td>
              <td className={cn('py-3 pr-4 text-copy-14 text-secondary', PHONE_ROW_FACT)}>{row.action ? CONTENT_ACTION_WORDS[row.action].short : 'Not known'}</td>
              <td className={cn('py-3 pr-4 text-copy-14 text-secondary', PHONE_ROW_FACT)}>{formatSweepDay(row.dismissedAt)}</td>
              {editable && (
                <td className={cn('py-3 text-right', PHONE_ROW_FACT)}>
                  <button type="button" className={LINK} disabled={restore.isPending} aria-label={`Put back ${row.query ?? 'this query'}`} onClick={() => restore.mutate({ path: { name: projectName, targetRef: row.targetRef } })}>
                    Put back
                  </button>
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
      <More {...paging} total={rows.length} itemLabel="queries" />
    </>
  )
}
