import { expect, test } from 'vitest'
import { checkBudget } from '../scripts/test-budget.mjs'

const node = process.versions.node
const file = { file: 'apps/web/test/report.test.tsx', project: 'web (dom)', tests: 4, isolated: true, cpuSeconds: 1, total: 1050 }
const timing = { slowFileThresholdSeconds: 2, fileCeilingSeconds: 20, slowFiles: {} }
const budget = { ...timing, projects: { 'web (dom)': { files: 6, tests: 24, isolatedFiles: 6, cpuSeconds: 6 } } }
function shards(version = node) {
  return Array.from({ length: 6 }, (_, i) => ({
    node: version, shard: { index: i + 1, count: 6 },
    files: [{ ...file, file: `apps/web/test/report-${i}.test.tsx` }],
  }))
}

test('combines shards separately per Node version and rejects one extra test on the final shard', () => {
  const reports = [...shards('22'), ...shards('24')]
  const check = () => checkBudget(reports, budget, ['22', '24'], 6)
  expect(check()).toEqual([])
  reports.at(-1)!.files[0]!.tests++
  expect(check).toThrowError(expect.objectContaining({
    code: 'TEST_BUDGET_EXCEEDED', message: expect.stringContaining('Node 24 web (dom) tests budget 24, actual 25'),
  }))
})

test('enforces file and isolation counts even with spare cases, and only warns on CPU', () => {
  const row = { ...file, tests: 3, isolated: false, cpuSeconds: 2 }
  const report = { node, shard: { index: 1, count: 1 }, files: [row] }
  const check = () => checkBudget([report], { ...timing, projects: { [file.project]: { files: 1, tests: 10, isolatedFiles: 0, cpuSeconds: 1 } } })
  expect(check()).toEqual([
    `Node ${node} web (dom) tests budget 10, actual 3. Lower the budget in test-setup/test-budget.json.`,
    `Node ${node} web (dom) cpuSeconds budget 1, actual 2.000`,
  ])
  row.project = 'new'
  expect(check).toThrowError(expect.objectContaining({
    code: 'TEST_BUDGET_EXCEEDED', message: expect.stringContaining('new files budget 0, actual 1'),
  }))
  row.project = file.project
  row.isolated = true
  expect(check).toThrowError(expect.objectContaining({
    code: 'TEST_BUDGET_EXCEEDED', message: expect.stringContaining('isolatedFiles budget 0, actual 1'),
  }))
  row.isolated = false
  report.files.push({ ...row, file: 'apps/web/test/report-filter.test.tsx' })
  expect(check).toThrowError(expect.objectContaining({
    code: 'TEST_BUDGET_EXCEEDED', message: expect.stringContaining('files budget 1, actual 2'),
  }))
})

test('incomplete or overlapping reports cannot pass the aggregate check', () => {
  const rows = shards()
  const check = () => checkBudget(rows, budget, [node], 6)
  expect(check()).toEqual([])
  const last = rows.pop()!
  expect(check).toThrowError(expect.objectContaining({ code: 'TEST_BUDGET_INCOMPLETE' }))
  rows.push(last, { ...last, files: [{ ...file, file: 'apps/web/test/another-report.test.tsx' }] })
  expect(check).toThrowError(expect.objectContaining({ code: 'TEST_BUDGET_INCOMPLETE' }))
  rows.pop()
  rows[5] = { ...last, files: rows[0]!.files }
  expect(check).toThrowError(expect.objectContaining({ code: 'TEST_BUDGET_INCOMPLETE' }))
})

test('warns on new slow files and growth above 50%, failing only beyond the hard ceiling', () => {
  const rows = shards()
  const listed = rows[0]!.files[0]!
  const fresh = rows[1]!.files[0]!
  const limits = { ...budget, slowFiles: { [listed.file]: 2.4 } }
  const check = () => checkBudget(rows, limits, [node], 6)
  listed.total = 3600
  fresh.total = 2000
  expect(check()).toEqual([])
  listed.total++
  fresh.total++
  expect(check()).toEqual([
    expect.stringContaining(`${listed.file} grew from 2.4s to 3.601s`),
    expect.stringContaining(`${fresh.file} is newly slow at 2.001s`),
  ])
  listed.total = 20_000
  expect(check).not.toThrow()
  listed.total++
  expect(check).toThrowError(expect.objectContaining({
    code: 'TEST_FILE_TOO_SLOW',
    message: expect.stringContaining(`${listed.file} ceiling 20s, actual 20.001s`),
    warnings: [expect.stringContaining(`${fresh.file} is newly slow at 2.001s`)],
  }))
})
