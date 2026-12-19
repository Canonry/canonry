import type { VisibilitySelectionState } from '../../lib/measurement-view-url.js'
import { formatPercent, RatioUnits } from '@canonry/canonry-contracts'
import type { ProjectCommandCenterVm } from '../../view-models.js'
import { splitPercentSign } from '../../lib/format-helpers.js'
import { METRIC_TONE_TEXT_CLASS } from '../../lib/tone-helpers.js'
import { InfoTooltip } from '../shared/InfoTooltip.js'
import { MentionShareBar } from './MentionShareBar.js'

export type MentionShareBreakdownVm = ProjectCommandCenterVm['mentionShareSummary']['breakdown']

type MentionScopeKey = 'non-brand' | 'branded' | 'pooled'

/** The denominator's name, rendered as visible text in the caption. Never
 *  demoted to a tooltip: a cropped screenshot of the figure must still carry
 *  which class it belongs to. */
const MENTION_SCOPE_WORD: Record<MentionScopeKey, string> = {
  'non-brand': 'Non-brand',
  branded: 'Branded',
  pooled: 'All queries',
}

/** One tooltip per scope, selected by what is actually rendered, so the
 *  explanation can never describe a denominator other than the one on screen. */
const MENTION_SCOPE_TOOLTIP: Record<MentionScopeKey, string> = {
  'non-brand': 'On queries that do not contain your name: of the brand names written into the answer text, the share that were yours. Branded queries are scored separately because you are named on nearly all of them and a competitor cannot be.',
  branded: 'On queries that contain your name: of the brand names written into the answer text, the share that were yours. This is recognition, not competitive placement, and it is never pooled with the non-brand figure.',
  pooled: 'This project has no brand name or domain to match on, so branded and non-brand queries could not be separated. This figure pools both and is not a competitive read. Set a display name or aliases to split them.',
}

const MENTION_COUNT_TOOLTIP = 'Mentioned = brand in the answer. Cited = domain in the sources. Neither implies the other.'

/**
 * Headline and caption detail for ONE class, derived only from that class's own
 * counters. Nothing here can read the other class, so no figure can be captioned
 * with the other class's denominator.
 */
function mentionClassFigures(
  breakdown: MentionShareBreakdownVm,
  opts: { hasCompetitors: boolean; noRun: boolean; unavailable: boolean; otherClassHasData: boolean; scope: MentionScopeKey },
): { headline: string; numeric: boolean; detail: string; showRows: boolean } {
  // Checked BEFORE `noRun`, because the two produce an identical all-zero
  // payload. `/overview` failing is swallowed by the dashboard fan-out, so
  // without this a project with a year of sweeps would be told, with no error
  // banner to contradict it, that it has never swept.
  if (opts.unavailable) {
    return { headline: 'No data', numeric: false, detail: 'could not load, refresh to retry', showRows: false }
  }
  if (opts.noRun) {
    return { headline: 'No data', numeric: false, detail: 'no check has run yet', showRows: false }
  }
  if (breakdown.snapshotsTotal === 0) {
    if (!opts.otherClassHasData) return { headline: 'No queries', numeric: false, detail: 'none tracked', showRows: false }
    return opts.scope === 'branded'
      ? { headline: 'No branded queries', numeric: false, detail: 'no tracked query names your brand', showRows: false }
      : { headline: 'No non-brand queries', numeric: false, detail: 'every tracked query names your brand', showRows: false }
  }
  if (breakdown.snapshotsWithAnswerText === 0) {
    return { headline: 'No answers', numeric: false, detail: 'no answer text in this run', showRows: false }
  }
  // A project-only denominator is never rendered as a 100% share chart.
  // The comparison beside this card says what is missing and offers the one
  // way to add a competitor, so this card states its own condition.
  if (!opts.hasCompetitors) {
    return {
      headline: 'No comparison',
      numeric: false,
      detail: `you were named in ${breakdown.projectMentionSnapshots} of ${breakdown.snapshotsWithAnswerText} answers`,
      showRows: false,
    }
  }
  if (breakdown.combinedMentionSnapshots === 0 || breakdown.score === null) {
    return {
      headline: 'No mentions',
      numeric: false,
      detail: `no brand named in ${breakdown.snapshotsWithAnswerText} answers`,
      showRows: false,
    }
  }
  return {
    // The API's 0..100 share, shown through the one percent format.
    headline: formatPercent(breakdown.score, RatioUnits.percent),
    numeric: true,
    detail: `${breakdown.projectMentionSnapshots} of ${breakdown.combinedMentionSnapshots} brand mentions`,
    showRows: true,
  }
}

/**
 * One class's ranked list, exactly as the server ranked it: every tracked
 * competitor gets a row, including the ones at zero, so "no competitor was named
 * in this class" is visible instead of being an absent row. Each share is the
 * server's own, never recomputed here, and the bar width is that share, so the
 * bar and the printed number can never disagree.
 */
function MentionShareRows({
  breakdown,
  projectLabel,
  scope,
}: {
  breakdown: MentionShareBreakdownVm
  scope: MentionScopeKey
  projectLabel: string
}) {
  if (breakdown.ranking.length === 0) return null

  const rows = breakdown.ranking.map(row => ({
    label: row.kind === 'project' ? `${projectLabel} (you)` : row.domain ?? '',
    mentions: row.mentionSnapshots,
    share: row.share,
    isYou: row.kind === 'project',
  }))

  return <MentionShareTable rows={rows} scope={scope} />
}

/** The mention-share table. Embed's most-mentioned card reuses it with `brands`
 *  for its brand-name rows. */
export function MentionShareTable({ rows, brands = false, scope = 'non-brand' }: {
  rows: readonly { label: string; mentions: number; share: number; isYou: boolean }[]
  brands?: boolean
  scope?: MentionScopeKey
}) {
  // A real table, not a header div over an unlabelled list. The columns carry
  // meaning that only the visual arrangement was expressing, so a screen reader
  // was reading "9" and "30.0%" with nothing to attach them to. `scope` on each
  // header is what associates them; the bar is decorative and aria-hidden,
  // since its width is the share the next cell already states.
  return (
    <table className={brands ? 'mention-share-table mention-share-brands' : 'mention-share-table'}>
      <caption className="sr-only">{brands ? 'Most mentioned competitors' : `${MENTION_SCOPE_WORD[scope]} brand mentions by domain, most mentioned first`}</caption>
      <thead>
        <tr className="mention-share-row mention-share-row-head">
          <th scope="col" className="mention-share-row-label">{brands ? 'Brand' : 'Domain'}</th>
          <th aria-hidden="true" />
          <th scope="col" className="mention-share-count">
            Mentions
            <InfoTooltip text={MENTION_COUNT_TOOLTIP} />
          </th>
          <th scope="col" className="mention-share-share">Share</th>
        </tr>
      </thead>
      <tbody className="mention-share-rows">
        {rows.map(row => (
          <tr key={`${row.isYou}:${row.label}`} className="mention-share-row">
            <th scope="row" className={`mention-share-row-label ${row.isYou ? 'text-heading text-label-14-strong' : 'text-secondary'}`}>
              {row.label}
            </th>
            <td aria-hidden="true">
              <MentionShareBar value={row.share} unit={RatioUnits.fraction} highlight={row.isYou && scope === 'non-brand'} />
            </td>
            <td className="mention-share-count">{row.mentions}</td>
            <td className="mention-share-share">{formatPercent(row.share)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

/** A figure with its caption, for Embed's most-mentioned card. */
export function MentionShareFigure({ figures, scopeLabel, toneClass }: {
  figures: { headline: string; numeric: boolean; detail: string }
  scopeLabel: string
  toneClass: string
}) {
  const headline = splitPercentSign(figures.headline)
  return (
    <>
      {figures.numeric ? (
        <p className={`mention-share-value ${toneClass}`}>
          {headline.figure}
          {headline.sign ? <span className="text-faint">{headline.sign}</span> : null}
        </p>
      ) : (
        <p className="mention-share-value-text">{figures.headline}</p>
      )}

      <p className="mention-share-caption">
        <span className="mention-share-caption-scope">{scopeLabel}</span>
        {` · ${figures.detail}`}
      </p>
    </>
  )
}

interface MentionShareProps {
  summary: ProjectCommandCenterVm['mentionShareSummary']
  projectLabel: string
  competitorDomains: string[]
  queryClass: VisibilitySelectionState['queryClass']
}

/** The report selects the class. All keeps the two denominators separate. */
export function MentionShare({ queryClass, ...props }: MentionShareProps) {
  const { summary } = props
  if (queryClass === 'unknown' || (summary.scope === 'pooled' && queryClass !== 'all')) {
    return <p className="text-copy-14 text-secondary">Mention share is unavailable for this query type.</p>
  }
  if (summary.scope === 'pooled') return <ClassShare {...props} scopeKey="pooled" />
  if (queryClass !== 'all') return <ClassShare {...props} scopeKey={queryClass} />
  if (!props.competitorDomains.length && !summary.unavailable) return <div className="mention-share">
    <h3 className="mention-share-label-text">Mention share</h3>
    <p className="text-copy-14 text-secondary">Track a competitor to compare brand mentions.</p>
  </div>
  return <>
    {(summary.breakdown.snapshotsTotal > 0 || summary.branded.snapshotsTotal === 0) && <ClassShare {...props} scopeKey="non-brand" />}
    {summary.branded.snapshotsTotal > 0 && <ClassShare {...props} scopeKey="branded" />}
  </>
}

function ClassShare({ summary, projectLabel, competitorDomains, scopeKey }: Omit<MentionShareProps, 'queryClass'> & { scopeKey: MentionScopeKey }) {
  const active = scopeKey === 'branded' ? summary.branded : summary.breakdown
  const other = scopeKey === 'branded' ? summary.breakdown : summary.branded
  const figures = mentionClassFigures(active, {
    scope: scopeKey,
    hasCompetitors: competitorDomains.length > 0,
    unavailable: summary.unavailable === true,
    noRun: summary.breakdown.snapshotsTotal === 0 && summary.branded.snapshotsTotal === 0,
    otherClassHasData: other.snapshotsTotal > 0,
  })
  // The figure and its sign, so the sign can be set apart as the other heroes do.
  const headline = splitPercentSign(figures.headline)
  // Tone bands are calibrated for competitive placement. Branded sits near 100
  // by construction and pooled is not a competitive read at all, so neither is
  // ever tone-coloured: a structural high number must not render as a green win.
  const toneClass = scopeKey === 'non-brand' ? METRIC_TONE_TEXT_CLASS[summary.tone] : 'text-secondary'

  return (
    <div className="mention-share">
      <div className="mention-share-head">
        <div className="mention-share-label">
          <h3 className="mention-share-label-text">Mention share</h3>
          <InfoTooltip text={MENTION_SCOPE_TOOLTIP[scopeKey]} />
        </div>
        {figures.numeric ? (
          <p className={`mention-share-value ${toneClass}`}>
            {headline.figure}
            {headline.sign ? <span className="text-faint">{headline.sign}</span> : null}
          </p>
        ) : (
          <p className="mention-share-value-text">{figures.headline}</p>
        )}
      </div>
      <p className="mention-share-caption">
        <span className="mention-share-class">{MENTION_SCOPE_WORD[scopeKey]}</span>
        {` · ${figures.detail}`}
      </p>

      {scopeKey === 'pooled' && (
        <p className="mention-share-note">Set a brand name to split branded from non-brand.</p>
      )}

      {figures.showRows && (
        <MentionShareRows
          breakdown={active}
          projectLabel={projectLabel}
          scope={scopeKey}
        />
      )}
    </div>
  )
}
