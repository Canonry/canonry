// Each query asks for a prefix of at most 50 rows and either four summary
// rows or none. Exhaust the production search's decision tree. A branch is
// a fresh oracle result, even at the last row where dropping a cursor can
// make a longer page smaller. No monotonicity assumption is needed.
import assert from 'node:assert/strict'
import { fitCompactPage, MEASUREMENT_PORTFOLIO_DEFAULT_LIMIT } from '../../packages/contracts/src/index.ts'

export function portfolioSizingPaths() {
  assert.equal(MEASUREMENT_PORTFOLIO_DEFAULT_LIMIT, 4)
  let paths = 0
  for (let requested = 0; requested <= 50; requested++) {
    for (const summaries of [0, 4]) {
      const minimum = Math.min(1, requested)
      // Explore the false child now and retain the true sibling. Replay
      // only the pure search, never serialize a report or run a query.
      const pending = [[]]
      while (pending.length) {
        const answers = pending.pop()
        const tried = new Set()
        const key = (rows, summary) => rows * 5 + summary
        let best
        const result = fitCompactPage(requested, summaries, (rows, summary) => {
          assert.ok(Number.isInteger(rows) && minimum <= rows && rows <= requested)
          assert.ok(Number.isInteger(summary) && 0 <= summary && summary <= summaries)
          const id = key(rows, summary)
          assert.ok(!tried.has(id), 'Serialized a compact page twice')
          tried.add(id)
          assert.ok(tried.size <= (summaries ? 11 : 8), 'Exceeded binary search budget')
          const i = tried.size - 1
          if (i === answers.length) {
            pending.push([...answers, true])
            answers.push(false)
          }
          if (!answers[i]) return undefined
          const page = Object.freeze({ rows, summary })
          if (!best || id > key(best.rows, best.summary)) best = page
          return page
        })
        assert.equal(tried.size, answers.length)
        assert.equal(result, best, 'Only return a page accepted by the size oracle')
        assert.ok(tried.has(key(requested, summaries)))
        if (result) {
          // Under monotone sizes between endpoints this additionally
          // establishes maximality, including an independently sized tail.
          if (result.rows < requested) {
            assert.ok(tried.has(key(requested, result.summary)))
            assert.ok(tried.has(key(result.rows + 1, result.summary)))
          }
          // A complete page may fit even when a one-row page cannot.
          // Summary search reserves space for the latter only.
          if (result.summary < summaries && (result.rows < requested || requested === minimum)) {
            assert.ok(tried.has(key(minimum, result.summary + 1)))
          }
        } else {
          assert.ok(tried.has(key(minimum, 0)), 'Refused a viable single row')
          assert.ok(tried.has(key(requested, 0)), 'Missed a terminal page without a cursor')
        }
        paths++
      }
    }
  }
  return paths
}
