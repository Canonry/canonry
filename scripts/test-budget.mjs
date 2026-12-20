// The aggregate CI job needs only Node. Each supported Node version runs the
// same files, so check its six shards together, never sum across versions.
import { readFileSync, readdirSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

function incomplete(reason) {
  throw Object.assign(new Error(`TEST_BUDGET_INCOMPLETE: ${reason}`), { code: 'TEST_BUDGET_INCOMPLETE' })
}

function mergeShards(reports, versions, shardCount) {
  const runs = new Map(versions.map(version => [version, { shards: new Set(), files: new Map() }]))
  for (const { node, shard, files } of reports) {
    const run = runs.get(node)
    if (!run || shard?.count !== shardCount || !Number.isInteger(shard.index)
        || shard.index < 1 || shard.index > shardCount || run.shards.has(shard.index)) {
      incomplete(`unexpected or duplicate shard for Node ${node}, index ${shard?.index}`)
    }
    run.shards.add(shard.index)
    if (!Array.isArray(files) || !files.length) incomplete(`empty shard ${shard.index} for Node ${node}`)
    for (const row of files) {
      if (!row.file || !row.project || !Number.isSafeInteger(row.tests) || row.tests < 0
          || typeof row.isolated !== 'boolean' || !Number.isFinite(row.cpuSeconds) || row.cpuSeconds < 0
          || run.files.has(row.file)) incomplete(`invalid or duplicate file ${row.file} on Node ${node}`)
      run.files.set(row.file, row)
    }
  }
  for (const [node, run] of runs) {
    if (run.shards.size !== shardCount) incomplete(`Node ${node} reported ${run.shards.size} of ${shardCount} shards`)
  }
  return runs
}

export function checkBudget(reports, budget, versions = [process.versions.node], shardCount = 1) {
  const warnings = []
  const exceeded = []
  const tooSlow = []
  const { slowFileThresholdSeconds: threshold, fileCeilingSeconds: ceiling, slowFiles } = budget
  if (!Number.isFinite(threshold) || threshold <= 0 || !Number.isFinite(ceiling) || ceiling <= threshold
      || !slowFiles || Object.values(slowFiles).some(time => !Number.isFinite(time) || time <= threshold)) {
    incomplete('invalid slow file thresholds or baseline')
  }
  for (const [node, { files }] of mergeShards(reports, versions, shardCount)) {
    const projects = new Map()
    for (const row of files.values()) {
      const metrics = projects.get(row.project) ?? { files: 0, tests: 0, isolatedFiles: 0, cpuSeconds: 0 }
      metrics.files++
      metrics.tests += row.tests
      metrics.isolatedFiles += Number(row.isolated)
      metrics.cpuSeconds += row.cpuSeconds
      projects.set(row.project, metrics)

      // Diagnostic totals include collection and setup. Keep comparisons in
      // milliseconds and round only the displayed value.
      if (!Number.isFinite(row.total) || row.total < 0) incomplete(`invalid timing for ${row.file}`)
      const before = slowFiles[row.file]
      const seconds = (row.total / 1000).toFixed(3)
      const file = `Node ${node} ${row.file}`
      if (row.total > ceiling * 1000) {
        tooSlow.push(`${file} ceiling ${ceiling}s, actual ${seconds}s`)
      } else if (before === undefined && row.total > threshold * 1000) {
        warnings.push(`${file} is newly slow at ${seconds}s`)
      } else if (before !== undefined && row.total > before * 1500) {
        warnings.push(`${file} grew from ${before}s to ${seconds}s`)
      }
    }
    for (const name of new Set([...Object.keys(budget.projects), ...projects.keys()])) {
      const actual = projects.get(name) ?? { files: 0, tests: 0, isolatedFiles: 0, cpuSeconds: 0 }
      // A new project starts at zero and needs an explicit reviewed budget.
      const limit = Object.hasOwn(budget.projects, name) ? budget.projects[name] : { files: 0, tests: 0, isolatedFiles: 0, cpuSeconds: 0 }
      for (const key of ['files', 'tests', 'isolatedFiles']) {
        if (!Number.isSafeInteger(limit[key]) || limit[key] < 0) incomplete(`invalid ${name} ${key} budget`)
        const detail = `Node ${node} ${name} ${key} budget ${limit[key]}, actual ${actual[key]}`
        if (actual[key] > limit[key]) exceeded.push(detail)
        else if (actual[key] < limit[key]) warnings.push(`${detail}. Lower the budget in test-setup/test-budget.json.`)
      }
      if (!Number.isFinite(limit.cpuSeconds) || limit.cpuSeconds < 0) incomplete(`invalid ${name} CPU budget`)
      if (actual.cpuSeconds > limit.cpuSeconds) {
        warnings.push(`Node ${node} ${name} cpuSeconds budget ${limit.cpuSeconds}, actual ${actual.cpuSeconds.toFixed(3)}`)
      }
    }
  }
  if (exceeded.length || tooSlow.length) {
    const code = exceeded.length ? 'TEST_BUDGET_EXCEEDED' : 'TEST_FILE_TOO_SLOW'
    const messages = [
      ...exceeded.map(detail => `TEST_BUDGET_EXCEEDED: ${detail}`),
      ...tooSlow.map(detail => `TEST_FILE_TOO_SLOW: ${detail}`),
    ]
    throw Object.assign(new Error(messages.join('\n')), { code, warnings })
  }
  return warnings
}

const readJSON = file => JSON.parse(readFileSync(file, 'utf8'))

export function enforceBudget(reports, versions, shardCount) {
  const budget = readJSON(new URL('../test-setup/test-budget.json', import.meta.url))
  const warn = warnings => {
    for (const warning of warnings) console.warn(`[test-budget] warning: ${warning}`)
  }
  try {
    warn(checkBudget(reports, budget, versions, shardCount))
    console.log(`[test-budget] passed for ${reports.length} report(s)`)
  } catch (error) {
    if (!error.warnings) throw error
    warn(error.warnings)
    console.error(error.message)
    process.exitCode = 1
  }
}

// Node resolves links in import.meta.url but not in argv. Comparing them raw would skip the check and exit 0.
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const [dir, count, ...versions] = process.argv.slice(2)
  if (!dir || !versions.length || !(Number(count) > 0)) throw new Error('Expected a report directory, shard count and Node versions')
  const reports = readdirSync(dir).map(subdir => readJSON(join(dir, subdir, 'test-budget-report.json')))
  enforceBudget(reports, versions, Number(count))
}
