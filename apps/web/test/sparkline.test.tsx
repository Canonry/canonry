import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'

import { Sparkline } from '../src/components/shared/Sparkline.js'

/** Geometry the component is built on; asserted against, not imported from it. */
const HEIGHT = 42
const PADDING = 5
const GUIDE_Y = HEIGHT - PADDING

function pointsOf(html: string): Array<{ x: number; y: number }> {
  const match = html.match(/<polyline[^>]*points="([^"]+)"/)
  if (!match) return []
  return match[1]!.split(' ').map(pair => {
    const [x, y] = pair.split(',')
    return { x: Number(x), y: Number(y) }
  })
}

describe('Sparkline', () => {
  it('renders one baseline measurement as a visible point, not a trend line', () => {
    const html = renderToStaticMarkup(<Sparkline points={[73]} tone="positive" />)

    expect(html).toContain('sparkline-provisional')
    expect(html).toContain('<circle')
    expect(html).toContain('class="sparkline-point"')
    expect(html).not.toMatch(/<circle[^>]*clip-path=/)
    expect(html).not.toContain('<polyline')
  })

  it('still draws the line below the sample floor, but marks it provisional', () => {
    // The real series that prompted this: three runs, 11 of 16 queries mentioned
    // becoming 10. Suppressing the line entirely was the first attempt and it
    // took the graph off the portfolio row, which is the wrong trade — a reader
    // scans that row FOR the shape. The sample size shows in the mark instead.
    const html = renderToStaticMarkup(<Sparkline points={[69, 69, 63]} tone="caution" />)

    expect(html).toContain('<polyline')
    expect(pointsOf(html)).toHaveLength(3)
    expect(html).toContain('sparkline-provisional')
  })

  it('draws full samples above the guide and gives a six-point move less height than a ninety-point move', () => {
    const html = renderToStaticMarkup(<Sparkline points={[69, 69, 63, 64]} tone="caution" />)
    expect(html).not.toContain('sparkline-provisional')
    const small = pointsOf(html).map(point => point.y)
    const large = pointsOf(renderToStaticMarkup(<Sparkline points={[95, 70, 40, 5]} tone="negative" />)).map(point => point.y)
    expect(small).toHaveLength(4)
    expect(large).toHaveLength(4)
    expect(Math.max(...large)).toBeLessThan(GUIDE_Y)
    const smallSwing = Math.max(...small) - Math.min(...small)
    expect(smallSwing).toBeGreaterThan(0)
    expect(smallSwing).toBeLessThan((Math.max(...large) - Math.min(...large)) / 2)
  })

  it('renders nothing at all for an empty series', () => {
    expect(renderToStaticMarkup(<Sparkline points={[]} tone="neutral" />)).toBe('')
  })
})
