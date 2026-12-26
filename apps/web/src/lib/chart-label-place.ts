export interface ChartPixel { x: number; y: number }

/** A 12px label: its baseline sits this far above or below what it stands next to. */
const ABOVE = 10
const BELOW = 19
/** What the text covers around its baseline, with the halo that cuts through a line behind it. */
const TEXT_TOP = 12
const TEXT_BOTTOM = 4

/** The part of a line between two x positions, as its highest and lowest pixel, or null where it has none. */
function lineSpan(line: readonly ChartPixel[], left: number, right: number): { top: number; bottom: number } | null {
  const ys = line.filter(point => point.x >= left && point.x <= right).map(point => point.y)
  line.slice(1).forEach((end, index) => {
    const start = line[index]!
    for (const x of [left, right]) {
      if (start.x < x && x < end.x) ys.push(start.y + (end.y - start.y) * (x - start.x) / (end.x - start.x))
    }
  })
  return ys.length > 0 ? { top: Math.min(...ys), bottom: Math.max(...ys) } : null
}

/**
 * The baseline of a point's label: above the point, or the nearest place where it covers no line.
 * Covering another line costs more than touching its own, since that hides a reading. A place past
 * another line comes last, because a label should stand beside the line it reads.
 */
export function placeChartLabel({ point, width, own, others, plot }: {
  point: ChartPixel
  width: number
  own: readonly ChartPixel[]
  others: readonly (readonly ChartPixel[])[]
  plot: { top: number; bottom: number }
}): number {
  const left = point.x - width / 2
  const right = point.x + width / 2
  const spans = others.flatMap(line => lineSpan(line, left, right) ?? [])
  const ownSpan = lineSpan(own, left, right)
  const places = [
    { baseline: point.y - ABOVE, cost: 0 },
    { baseline: point.y + BELOW, cost: 0 },
    ...[...spans.map(span => ({ span, cost: 3 })), ...(ownSpan ? [{ span: ownSpan, cost: 1 }] : [])].flatMap(({ span, cost }) => [
      { baseline: Math.min(span.top, point.y) - ABOVE, cost },
      { baseline: Math.max(span.bottom, point.y) + BELOW, cost },
    ]),
  ]
  const covers = (span: { top: number; bottom: number }, baseline: number) =>
    span.top < baseline + TEXT_BOTTOM && span.bottom > baseline - TEXT_TOP
  const costOf = ({ baseline, cost }: { baseline: number; cost: number }) => cost
    + (baseline - TEXT_TOP < plot.top || baseline + TEXT_BOTTOM > plot.bottom ? 100 : 0)
    + spans.filter(span => covers(span, baseline)).length * 10
    + (ownSpan && covers(ownSpan, baseline) ? 2 : 0)
  return places.reduce((best, place) => {
    const difference = costOf(place) - costOf(best)
    return difference < 0 || (difference === 0 && place.cost > 0 && Math.abs(place.baseline - point.y) < Math.abs(best.baseline - point.y)) ? place : best
  }).baseline
}
