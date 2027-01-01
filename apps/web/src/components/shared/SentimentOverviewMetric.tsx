import { formatPercent, RatioUnits, type SentimentHeadline, type SentimentOverview } from '@canonry/canonry-contracts'
import { isEmbed } from '../../api.js'
import { InfoTooltip } from './InfoTooltip.js'

/**
 * Fewer ratings than this and a class line's Favorable column shows the empty
 * value instead of a favorable share, and the portfolio figure reads "too few":
 * one or two ratings swing the share from 0% to 100%. The Rated column still
 * shows its share of answers rated, and the rated outcome counts stay in
 * Details. Query rows keep their share beside its rating count.
 */
export const SENTIMENT_MIN_RATED = 10
export function showsFavorableShare(judged: number): boolean { return judged >= SENTIMENT_MIN_RATED }

export const SENTIMENT_OVERVIEW_COPY = {
  states: { disabled: 'Sentiment is off.', 'not-measured': 'No ratings yet.', processing: 'Analyzing sentiment…', canceled: 'Analysis canceled.', partial: 'Partial results.', failed: 'Analysis failed.', complete: 'Analysis complete.', unsupported: 'Sentiment unavailable.' },
  tooFew: 'too few',
  overall: 'Favorable share of ratings in answers to branded queries. Each saved answer-subject assessment counts once. Answers with no opinion, or where it is unclear who they name, are left out.',
} as const

/** The Wilson interval in the shared percent format, or null when nothing was judged. */
export function sentimentIntervalText(score: Pick<SentimentHeadline['score'], 'interval'>): string | null {
  return score.interval ? `${formatPercent(score.interval.low, RatioUnits.fraction)} to ${formatPercent(score.interval.high, RatioUnits.fraction)}` : null
}

/** An overview shows the measured branded score, or no sentiment metric: non-brand answers name you only to recommend you. */
export function showsSentimentOverview(value?: SentimentOverview): value is SentimentOverview {
  return Boolean(value?.configured && value.branded.coverage.judged > 0 && value.branded.score.favorableRate !== null) && !isEmbed()
}

/**
 * Portfolio values come from the existing overview response, never separate
 * per-card requests. Below {@link SENTIMENT_MIN_RATED} ratings the figure
 * reads "too few", as the Tone card does; the counts stay in the ⓘ.
 */
export function SentimentOverviewMetric({ value }: { value?: SentimentOverview }) {
  if (!showsSentimentOverview(value)) return null
  const headline = value.branded
  const judged = headline.coverage.judged
  const interval = sentimentIntervalText(headline.score)
  const detail = `${SENTIMENT_OVERVIEW_COPY.overall} ${judged} of ${headline.coverage.selected} judged${interval ? `, 95% interval ${interval}` : ''}. ${headline.provisional ? 'Provisional. ' : ''}${SENTIMENT_OVERVIEW_COPY.states[headline.state]}${headline.reason ? ` ${headline.reason}` : ''}`
  return <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-label-13 text-secondary" data-sentiment-score>
    <span>Branded sentiment</span>
    <span className="inline-flex items-center gap-x-1">
      {showsFavorableShare(judged)
        ? <span className="tabular-nums text-primary">{headline.score.favorableDisplay} favorable<span className="sr-only"> judgments, branded queries</span></span>
        : <span>{SENTIMENT_OVERVIEW_COPY.tooFew} ratings<span className="sr-only"> for a favorable share, {judged} of {SENTIMENT_MIN_RATED} needed, branded queries</span></span>}
      <span className="relative z-10"><InfoTooltip text={detail} placement="bottom" /></span>
    </span>
  </div>
}
