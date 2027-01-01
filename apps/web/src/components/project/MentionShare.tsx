import { formatPercent, RatioUnits } from '@canonry/canonry-contracts'
import { splitPercentSign } from '../../lib/format-helpers.js'
import { InfoTooltip } from '../shared/InfoTooltip.js'
import { MentionShareBar } from './MentionShareBar.js'

const MENTION_COUNT_TOOLTIP = 'Mentioned = brand in the answer. Cited = domain in the sources. Neither implies the other.'

/** The brand rows of an embed's most-mentioned card, in the server's own order. */
export function MentionShareTable({ rows }: {
  rows: readonly { label: string; mentions: number; share: number; isYou: boolean }[]
}) {
  // A real table, not a header div over an unlabelled list. The columns carry
  // meaning that only the visual arrangement was expressing, so a screen reader
  // was reading "9" and "30.0%" with nothing to attach them to. `scope` on each
  // header is what associates them; the bar is decorative and aria-hidden,
  // since its width is the share the next cell already states.
  return (
    <table className="mention-share-table mention-share-brands">
      <caption className="sr-only">Most mentioned competitors</caption>
      <thead>
        <tr className="mention-share-row mention-share-row-head">
          <th scope="col" className="mention-share-row-label">Brand</th>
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
              <MentionShareBar value={row.share} unit={RatioUnits.fraction} highlight={row.isYou} />
            </td>
            <td className="mention-share-count">{row.mentions}</td>
            <td className="mention-share-share">{formatPercent(row.share)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

/** A figure with its caption, for the same card. */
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
