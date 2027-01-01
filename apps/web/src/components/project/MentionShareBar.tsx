import { RatioUnits, type RatioUnit } from '@canonry/canonry-contracts'

/** Geometry only. Latest-check shares are fractions, history shares are percentages.
 * The adjacent table cell or label supplies the accessible value. */
export function MentionShareBar({ value, unit, highlight, color }: {
  value: number
  unit: RatioUnit
  highlight: boolean
  color?: string
}) {
  const width = unit === RatioUnits.fraction ? value * 100 : value
  return (
    <span className="mention-share-bar" aria-hidden="true">
      <span
        className={`mention-share-bar-fill ${highlight ? 'bg-positive-500/90' : 'bg-mono-500/80'}`}
        style={{ backgroundColor: color, width: `${width}%` }}
      />
    </span>
  )
}
