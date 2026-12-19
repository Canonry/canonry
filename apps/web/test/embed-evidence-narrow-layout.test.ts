import { expect, test } from 'vitest'
import { compileAppStyles, parseCompiledCss } from './compiled-app-css.js'

const GRID_PLACEMENT = /^grid-(?:area|row|column)(?:-start|-end)?$/

// A phone-width embed reflows each evidence row into two columns: the query on
// its own line, then Mentioned beside Cited, then the latest change. That order
// comes from auto-placement in DOM order. A rule that pins any other cell to a
// grid position moves Cited out from beside Mentioned.
test('the narrow embed evidence layout pins only the query cell to a grid position', async () => {
  const rules = parseCompiledCss(await compileAppStyles([]))
  const narrowEmbed = rules.filter(rule =>
    rule.context.some(context => context.startsWith('@container') && context.includes('47.5rem'))
    && rule.selector.includes('.app-shell-embed .query-evidence-table'))
  // The block still exists, so an empty result below cannot pass by accident.
  expect(narrowEmbed.some(rule => rule.declarations.some(([property, value]) => property === 'display' && value === 'grid'))).toBe(true)

  const placements = narrowEmbed.flatMap(rule => rule.declarations
    .filter(([property]) => GRID_PLACEMENT.test(property))
    .map(([property, value]) => `${rule.selector} { ${property}: ${value} }`))
  expect(placements).toEqual(['.app-shell-embed .query-evidence-table .evidence-query-cell { grid-column: 1 / -1 }'])
})
