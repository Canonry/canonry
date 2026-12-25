import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { AiVisibilitySetupTrack, VisibilityReportRate, VisibilityReportResponse } from '@canonry/canonry-contracts'
import {
  getApiV1ProjectsByNameQueriesOptions,
  getApiV1ProjectsByNameVisibilityReportOptions,
  getApiV1RunsByIdOptions,
} from '@canonry/canonry-api-client/react-query'

import { heyClient } from '../../api.js'
import { excludedAnswersFlag, withheldRateLabel, withheldRateReason, type CoverageSignal } from '../../lib/format-helpers.js'
import { DEFAULT_QUERY_STALE_MS } from '../../queries/query-client.js'
import { InfoTooltip } from '../shared/InfoTooltip.js'
import { Button } from '../ui/button.js'
import { ClassResultTable, CountOf, FeaturedAnswer, FirstResultTable, featuredSetupAnswer } from './FirstResult.js'

const CLASS_LABELS = { 'non-brand': 'Non-brand', branded: 'Branded', unknown: 'All queries' } as const

/** "3 of 7 answers", with a flag for what the rate left out, or why the report gives no rate. */
function AnswerShare({ value, signal }: { value: VisibilityReportRate; signal: CoverageSignal }) {
  if (value.numerator === null || value.denominator === null) {
    const reason = value.reason === 'evidence-incomplete' ? 'Some answers are missing, so there is no rate.' : withheldRateReason(value)
    return <span className="inline-flex items-center gap-1 text-label-14 text-secondary">{withheldRateLabel(value)}{reason ? <InfoTooltip text={reason} /> : null}</span>
  }
  const excluded = excludedAnswersFlag(value, signal)
  return (
    <>
      <CountOf count={value.numerator} total={value.denominator} one="answer" many="answers" />
      {excluded ? <InfoTooltip tone="caution" label={excluded.label} text={excluded.text} /> : null}
    </>
  )
}

/** The classes this check has answers for, non-brand first. Without a class there is one row for all of them. */
function answeredClasses({ populations }: VisibilityReportResponse) {
  const answered = populations.filter(population => population.summary.answerCount > 0)
  const classed = (['non-brand', 'branded'] as const).flatMap(queryClass => answered.filter(population => population.queryClass === queryClass))
  return classed.length > 0 ? classed : answered
}

/**
 * What a finished check found, in the numbers AI Visibility shows for it: they
 * come from the same report. It counts answers, and in an Advanced project the
 * ones that name a Property. The run's own counts are by query and only know
 * the brand, so they stand in where the report has no rate for this check.
 */
export function CheckResult({ projectName, track, result, isBaseline }: {
  projectName: string
  track: Pick<AiVisibilitySetupTrack, 'runId' | 'runIds' | 'finishedAt'>
  result: NonNullable<AiVisibilitySetupTrack['result']>
  isBaseline: boolean
}) {
  // A check of one run is read by its id. One over several locations has a run for each, and its time names them all.
  const check = track.runIds.length === 1 ? { runId: track.runIds[0] } : track.finishedAt ? { to: track.finishedAt } : {}
  const report = useQuery({
    ...getApiV1ProjectsByNameVisibilityReportOptions({
      client: heyClient,
      path: { name: projectName },
      // Only the totals are read.
      query: { queryClass: 'all', limit: 1, ...check },
    }),
    retry: false,
    staleTime: DEFAULT_QUERY_STALE_MS,
  })
  if (report.isPending) return <p role="status" className="text-copy-14 text-secondary">Loading the result…</p>
  if (report.isError) {
    return (
      <div role="alert" className="flex flex-wrap items-center gap-3 text-copy-14 text-primary">
        The result could not be loaded.
        <Button type="button" variant="secondary" size="sm" onClick={() => { void report.refetch() }}>Try again</Button>
      </div>
    )
  }

  const caption = isBaseline ? 'First AI Visibility check by query class' : 'Latest AI Visibility check by query class'
  const { mode, run } = report.data.selection
  const isAdvanced = mode === 'advanced'
  // By time the report goes past a check of a few queries, so it can answer with an earlier one.
  const rows = run.id !== null && track.runIds.includes(run.id) ? answeredClasses(report.data) : []
  // A check that stopped partway has no rate, but what its saved answers found is worth showing.
  const answersMissing = rows.some(row => row.summary.mentionCoverage.reason === 'evidence-incomplete')
  const unclassified = rows.some(row => row.queryClass === 'unknown') ? undefined : report.data.populations.find(population => population.queryClass === 'unknown')
  return (
    <>
      {rows.length === 0 || (answersMissing && !isAdvanced) ? (
        <FirstResultTable byClass={result.queryCountsByClass} pooled={result.queryCounts} caption={caption} />
      ) : (
        <ClassResultTable
          caption={caption}
          unclassifiedQueries={unclassified?.summary.queryCount ?? 0}
          rows={rows.map(row => ({
            label: CLASS_LABELS[row.queryClass],
            mentioned: <AnswerShare value={row.summary.mentionCoverage} signal="mentioned" />,
            cited: <AnswerShare value={row.summary.citationCoverage} signal="cited" />,
          }))}
        />
      )}
      {isBaseline ? <p className="mt-3 text-copy-13 text-secondary">Later checks are compared with this baseline.</p> : null}
      {/* The run marks an answer by the brand. In an Advanced project that can contradict the row above. */}
      {track.runId && !isAdvanced ? <ExampleAnswer runId={track.runId} projectName={projectName} /> : null}
    </>
  )
}

/** One saved answer from the check, read only when someone opens it. */
function ExampleAnswer({ runId, projectName }: { runId: string; projectName: string }) {
  const [open, setOpen] = useState(false)
  const run = useQuery({
    ...getApiV1RunsByIdOptions({ client: heyClient, path: { id: runId } }),
    enabled: open,
  })
  const queries = useQuery({
    ...getApiV1ProjectsByNameQueriesOptions({ client: heyClient, path: { name: projectName } }),
    enabled: open,
  })
  const featured = run.data
    ? featuredSetupAnswer(run.data.snapshots ?? [], queryId => queries.data?.find(query => query.id === queryId)?.queryClass)
    : undefined
  return (
    <details className="mt-3" onToggle={event => setOpen(event.currentTarget.open)}>
      <summary className="cursor-pointer py-1 text-label-14 text-link">Example answer</summary>
      <div className="mt-3 border-t border-default pt-4">
        {run.isPending
          ? <p role="status" className="text-copy-14 text-secondary">Loading the answer…</p>
          : run.isError
            ? <p role="alert" className="text-copy-14 text-negative">The answer could not be loaded.</p>
            : featured
              ? <FeaturedAnswer answer={featured} />
              : <p className="text-copy-14 text-secondary">This check saved no answer text.</p>}
      </div>
    </details>
  )
}
