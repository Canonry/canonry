import { type ApiClient, createApiClient } from '../client.js'
import {
  MentionIdentities,
  OUTSTANDING_PROVIDER_BATCH_STATUSES,
  ProviderBatchStatuses,
  RunStatuses,
  defaultProviderDisplayName,
  describeError,
  formatMicros,
  formatRunErrorOneLine,
  mayStillBeFilled,
  providerConnectionName,
  providerFailureRemedy,
  resolveProviderInput,
  runEngineFailures,
  shellQuote,
  type ProviderAccountStreak,
  type ProviderBatchSummaryDto,
  type ProviderDispatchMode,
  type RunAdmissionDto,
  type TriggerAllRunsRequest,
  type RunPreviewDto,
  type RunCompletenessDto,
  type RunDetailDto,
  type RunDto,
  type RunErrorDto,
  type RunUsageSummaryRow,
} from '@canonry/canonry-contracts'
import { type CliExitCode, CliError, EXIT_SYSTEM_ERROR, EXIT_USER_ERROR, errorCodeFor, exitCodeFor, isMachineFormat, mostSevereExitCode, systemError } from '../cli-error.js'
import { emitJsonl, printJson } from '../cli-output.js'
import { SNAPSHOT_CELL_LEGEND, citationGlyph, mentionGlyph } from '../snapshot-cell.js'

function getClient() {
  return createApiClient()
}

/** Preview only the default full manual sweep, without reserving work or calling an engine. */
export async function previewRun(project: string, format?: string): Promise<void> {
  const preview = await getClient().previewRun(project)
  if (format === 'jsonl') {
    emitJsonl([preview])
    return
  }
  if (format === 'json') {
    printJson(preview)
    return
  }
  const reasons: Record<NonNullable<RunPreviewDto['blockedReason']>, string> = {
    'unpublished-plan': 'Publish the Advanced Measurement draft first.',
    'no-queries': 'Add queries first.',
    'no-provider': 'Connect an answer provider first.',
    'providers-failing': 'Fix the held provider accounts first.',
    'run-in-progress': `A sweep is already active (${preview.activeRunId}).`,
  }
  console.log(`Sweep preview: ${project}${preview.revision === null ? '' : ` · published revision ${preview.revision}`}`)
  console.log(`  ${preview.queryCount} queries${preview.assignmentCount === null ? '' : ` · ${preview.assignmentCount} assignments`}`)
  for (const population of preview.queryClasses) console.log(`  ${population.queryCount} ${population.queryClass} queries${population.assignmentCount === null ? '' : ` · ${population.assignmentCount} assignments`}`)
  console.log(`  ${preview.requestCount} runnable requests · ${preview.expectedRequestCount} planned answers`)
  for (const engine of preview.engines) console.log(`  ${engine.provider}${engine.models.length ? ` (${engine.models.join(', ')})` : ''}: ${engine.requestCount} requests${engine.available ? '' : ' · unavailable'}`)
  for (const location of preview.locations) console.log(`  Location: ${location.location ?? 'No location'} · ${location.requestCount} requests`)
  for (const [provider, held] of Object.entries(preview.admission.providers)) console.log(`  Held: ${providerAccountStreakLine(provider, held)}`)
  console.log(preview.blockedReason === null ? '  Ready to start.' : `  ${reasons[preview.blockedReason]}`)
}

const TERMINAL_STATUSES = new Set(['completed', 'partial', 'failed', 'cancelled'])

/** One provider held back because it keeps failing on its account, as the CLI prints it. */
export function providerAccountStreakLine(provider: string, streak: ProviderAccountStreak): string {
  return `${provider} (${streak.code}): failed on its account in each of its last ${streak.consecutiveRuns} runs; `
    + `called again after ${streak.retryAfter}`
}

function providersThatKeepFailing(count: number): string {
  return count === 1
    ? 'a provider that keeps failing on its account'
    : `${count} providers that keep failing on their accounts`
}

/** What to do about held-back providers, for a project the operator can name. */
function providerAccountFixLine(project: string): string {
  return 'Fix the key, access or billing in the provider\'s console. Saving a new key, model or endpoint '
    + '(`canonry settings provider <name> --api-key <key>`, or `--model <model>` or `--base-url <url>` in place of the key) retries at once; '
    + `\`canonry run ${shellQuote(project)} --force\` calls every provider now.`
}

/**
 * Compare decisions without depending on provider-map or field insertion order.
 */
function admissionDecisionKey(admission: RunAdmissionDto): string {
  return JSON.stringify([
    admission.refused,
    admission.retryAfter,
    Object.entries(admission.providers).sort(([left], [right]) => left.localeCompare(right))
      .map(([provider, streak]) => [provider, streak.code, streak.consecutiveRuns, streak.since, streak.latestRunId, streak.retryAfter]),
  ])
}

function admissionScopeLines(admission: RunAdmissionDto, label: string, showAllowed: boolean): string[] {
  const held = Object.entries(admission.providers)
  if (held.length === 0) return showAllowed ? [`${label}: no providers held back.`] : []
  const retry = label === 'Manual sweep'
    ? `it can retry after ${admission.retryAfter}`
    : `scheduled sweeps skip their slots until ${admission.retryAfter}`
  return [
    admission.refused
      ? `${label}: refused (PROVIDERS_FAILING). Every provider it would call keeps failing on its account; ${retry}.`
      : `${label}: skips ${providersThatKeepFailing(held.length)}; the rest run.`,
    ...held.map(([provider, streak]) => `  ${providerAccountStreakLine(provider, streak)}`),
  ]
}

/** Keep one next-sweep decision unless scheduled and manual provider scopes differ. */
export function runAdmissionLines(project: string, admission: RunAdmissionDto | undefined, manualAdmission?: RunAdmissionDto): string[] {
  if (!admission) return []
  const differs = manualAdmission !== undefined && admissionDecisionKey(admission) !== admissionDecisionKey(manualAdmission)
  const lines = differs
    ? [...admissionScopeLines(admission, 'Scheduled sweep', true), ...admissionScopeLines(manualAdmission, 'Manual sweep', true)]
    : admissionScopeLines(admission, 'Next sweep', false)
  return lines.length > 0 ? [...lines, providerAccountFixLine(project)] : []
}

/** The providers a queued run will not call, as the trigger output prints them. */
function printSkippedProviders(project: string, skipped: RunDto['skippedProviders']): void {
  const held = Object.entries(skipped ?? {})
  if (held.length === 0) return
  console.log(`\nNot calling ${providersThatKeepFailing(held.length)}:`)
  for (const [provider, streak] of held) console.log(`  ${providerAccountStreakLine(provider, streak)}`)
  console.log(providerAccountFixLine(project))
}

/** A run `--wait` reported on, with what the exit error needs to name it. */
type WaitedRun = { runId: string; status: string; project?: string; location?: string | null; error?: RunErrorDto | null }

/**
 * A project `run --all` started no run for: the code and exit code its start
 * failed with, which `run <project>` with the same flags would have exited with.
 */
type NotStartedProject = { project: string; code: string; exitCode: CliExitCode; error: string }

/** The projects `run --all` started no run for, out of how many it tried. */
type NotStarted = { projectCount: number; projects: readonly NotStartedProject[] }

function notStartedSentence({ projectCount, projects }: NotStarted): string {
  return `Could not start a run for ${projects.length} of ${projectCount} project${projectCount === 1 ? '' : 's'}: `
    + projects.map(p => `${p.project}: ${p.error}`).join('; ')
}

/**
 * The exit code of `--wait`, decided after the full output is printed so
 * stdout never changes. A `failed` run exits 2: every provider call failed,
 * so the sweep is worth retrying once the cause is fixed. `partial` saved its
 * answers (`canonry run fill` finishes it), `cancelled` was an operator's
 * decision, and a run still waiting on a provider batch reads `running`, so
 * each of those exits 0.
 */
function throwIfWaitedRunFailed(waited: readonly WaitedRun[], notStarted?: NotStarted): void {
  const failed = waited.filter(r => r.status === RunStatuses.failed)
  if (failed.length === 0) return
  const reason = (r: WaitedRun) => (r.error ? formatRunErrorOneLine(r.error) : null)
  const label = (r: WaitedRun) => [r.project, r.location ? `(${r.location})` : null, `run ${r.runId}`].filter(Boolean).join(' ')
  const message = waited.length === 1
    ? `Run ${failed[0]!.runId} failed${reason(failed[0]!) ? `: ${reason(failed[0]!)}` : ''}`
    : `${failed.length} of ${waited.length} runs failed: ${failed.map(r => `${label(r)}${reason(r) ? `: ${reason(r)}` : ''}`).join('; ')}`
  // `run --all` also names the projects it started no run for. A failed run
  // already exits 2, the most severe code, so it keeps its code.
  const alsoNotStarted = notStarted && notStarted.projects.length > 0 ? notStarted : null
  throw new CliError({
    code: 'RUN_FAILED',
    message: alsoNotStarted ? `${message.replace(/\.$/, '')}. ${notStartedSentence(alsoNotStarted)}` : message,
    exitCode: EXIT_SYSTEM_ERROR,
    details: {
      waitedRunCount: waited.length,
      failedRuns: failed.map(r => ({
        runId: r.runId,
        ...(r.project ? { project: r.project } : {}),
        ...(r.location ? { location: r.location } : {}),
        error: reason(r),
      })),
      ...(alsoNotStarted ? { notStarted: alsoNotStarted.projects } : {}),
    },
  })
}

/**
 * The exit code of `run --all`, decided once every project's row is printed,
 * so stdout never changes. Each project counts as `run <project>` with the
 * same flags would exit: a start that was refused or failed exits with its own
 * code (1 refused, 2 a server or network failure), and under `--wait` a run
 * that ended `failed` exits 2. The command exits with the most severe of them,
 * so exit 0 means every project started a run, and with `--wait` that none of
 * those runs failed.
 */
function throwIfRunAllFailed(notStarted: NotStarted, waited: readonly WaitedRun[] | null): void {
  if (waited) throwIfWaitedRunFailed(waited, notStarted)
  if (notStarted.projects.length === 0) return
  throw new CliError({
    code: 'RUNS_NOT_STARTED',
    message: notStartedSentence(notStarted),
    exitCode: mostSevereExitCode(notStarted.projects.map(p => p.exitCode)),
    details: { projectCount: notStarted.projectCount, notStarted: notStarted.projects },
  })
}

export async function showRunAdmission(project: string, selection: 'manual' | 'scheduled', format?: string): Promise<void> {
  const admission = await getClient().runAdmission(project, selection)
  if (isMachineFormat(format)) return printJson(admission)
  for (const line of admissionScopeLines(admission, `${project} (${selection})`, true)) console.log(line)
}

export async function triggerRunBatch(request: TriggerAllRunsRequest, format?: string): Promise<void> {
  const rows = await getClient().triggerAllRuns(request)
  if (format === 'jsonl') emitJsonl(rows)
  else if (isMachineFormat(format)) printJson(rows)
  else for (const row of rows) console.log(`${row.projectName}  ${row.status}  ${'id' in row ? row.id : row.error}`)
  const projects: NotStartedProject[] = rows.flatMap(row => 'id' in row ? [] : [{
    project: row.projectName, code: row.errorCode ?? 'RUN_IN_PROGRESS', error: row.error, exitCode: EXIT_USER_ERROR,
  }])
  throwIfRunAllFailed({ projectCount: rows.length, projects }, null)
}

export async function triggerRun(project: string, opts?: { provider?: string; queries?: string[]; groups?: string[]; targets?: string[]; wait?: boolean; format?: string; location?: string; allLocations?: boolean; noLocation?: boolean; probe?: boolean; dispatchMode?: ProviderDispatchMode; force?: boolean }): Promise<void> {
  const client = getClient()
  const body: Record<string, unknown> = {}
  if (opts?.provider) {
    // Support comma-separated providers and 'cdp' shorthand expansion
    const providerInputs = opts.provider.split(',').map(s => s.trim()).filter(Boolean)
    const resolved = providerInputs.flatMap(p => resolveProviderInput(p))
    body.providers = resolved.length > 0 ? resolved : providerInputs
  }
  if (opts?.queries?.length) {
    body.queries = opts.queries
  }
  // Only send the halves the operator named: an empty list would read as
  // "measure nothing" rather than "measure everything".
  if (opts?.groups?.length || opts?.targets?.length) {
    body.measurementScope = {
      ...(opts.groups?.length ? { groups: opts.groups } : {}),
      ...(opts.targets?.length ? { targets: opts.targets } : {}),
    }
  }
  if (opts?.location) {
    body.location = opts.location
  }
  if (opts?.allLocations) {
    body.allLocations = true
  }
  if (opts?.noLocation) {
    body.noLocation = true
  }
  if (opts?.probe) {
    body.trigger = 'probe'
  }
  if (opts?.dispatchMode) {
    body.dispatchMode = opts.dispatchMode
  }
  if (opts?.force) {
    body.force = true
  }
  const response = await client.triggerRun(project, body)

  // allLocations returns HTTP 207 with an array of per-location run objects
  if (Array.isArray(response)) {
    const locationRuns = response as Array<{ id: string; status: string; kind: string; location?: string; error?: string; skippedProviders?: RunDto['skippedProviders'] }>
    if (isMachineFormat(opts?.format)) {
      if (opts?.wait) {
        const finals = await Promise.all(
          locationRuns.map(async r => (!r.id || r.status === 'conflict' ? null : pollRun(client, r.id, false))),
        )
        printJson(locationRuns.map((r, i) => finals[i] ? { ...r, ...finals[i] } : r))
        throwIfWaitedRunFailed(locationRuns.flatMap((r, i) => {
          const final = finals[i]
          return final ? [{ runId: final.id, status: final.status, project, location: r.location ?? null, error: final.error }] : []
        }))
      } else {
        printJson(locationRuns)
      }
      return
    }

    console.log(`Triggered ${locationRuns.length} location sweep(s) — ${locationRuns.length}× API calls:\n`)
    console.log('  LOCATION         RUN ID                                STATUS')
    console.log('  ───────────────  ────────────────────────────────────  ──────────')
    for (const r of locationRuns) {
      const loc = (r.location ?? '(unknown)').padEnd(15)
      const id = (r.id ?? '(conflict)').padEnd(36)
      console.log(`  ${loc}  ${id}  ${r.status}`)
    }
    // One admission decision covers the whole fan-out.
    printSkippedProviders(project, locationRuns.find(r => r.skippedProviders)?.skippedProviders)

    if (opts?.wait) {
      const pending = locationRuns.filter(r => r.id && r.status !== 'conflict' && !TERMINAL_STATUSES.has(r.status))
      const errors = new Map<string, RunErrorDto | null | undefined>()
      if (pending.length > 0) {
        process.stderr.write(`Waiting for ${pending.length} run(s)`)
        const batchWaits = new Map<string, string>()
        await Promise.all(
          pending.map(async (r) => {
            const final = await pollRun(client, r.id)
            r.status = final.status
            errors.set(r.id, final.error)
            const waiting = batchWaitLine(final)
            if (waiting) batchWaits.set(r.id, waiting)
          }),
        )
        process.stderr.write('\n')
        console.log('\nFinal statuses:')
        for (const r of locationRuns) {
          const loc = (r.location ?? '(unknown)').padEnd(15)
          console.log(`  ${loc}  ${r.status}`)
        }
        if (batchWaits.size > 0) console.log('')
        for (const r of locationRuns) {
          const waiting = batchWaits.get(r.id)
          if (waiting) console.log(`  ${r.location ?? '(unknown)'}: ${waiting}`)
        }
      }
      throwIfWaitedRunFailed(locationRuns
        .filter(r => r.id && r.status !== 'conflict')
        .map(r => ({ runId: r.id, status: r.status, project, location: r.location ?? null, error: errors.get(r.id) })))
    }
    return
  }

  const run = response

  if (opts?.wait && run.id && !TERMINAL_STATUSES.has(run.status)) {
    const showProgress = !isMachineFormat(opts?.format)
    if (showProgress) process.stderr.write(`Run ${run.id} started`)
    const result = await pollRun(client, run.id, showProgress)
    if (isMachineFormat(opts?.format)) {
      printJson(result)
    } else {
      process.stderr.write('\n')
      printRunDetail(result)
      const waiting = batchWaitLine(result)
      if (waiting) console.log(`\n${waiting}`)
    }
    throwIfWaitedRunFailed([{ runId: result.id, status: result.status, project, error: result.error }])
    return
  }

  if (opts?.wait && (TERMINAL_STATUSES.has(run.status) || !run.id)) {
    // If it's already finished or failed to start, don't poll
    const result = run.id ? await client.getRun(run.id) : run as unknown as RunDetailDto
    if (isMachineFormat(opts?.format)) {
      printJson(result)
    } else {
      printRunDetail(result)
    }
    throwIfWaitedRunFailed([{ runId: result.id, status: result.status, project, error: result.error }])
    return
  }

  if (isMachineFormat(opts?.format)) {
    printJson(run)
    return
  }

  console.log(`Run created: ${run.id}`)
  console.log(`  Kind:   ${run.kind}`)
  console.log(`  Status: ${run.status}`)
  if (opts?.provider) {
    console.log(`  Provider: ${opts.provider}`)
  }
  printSkippedProviders(project, run.skippedProviders)
}

export async function triggerRunAll(opts?: { provider?: string; wait?: boolean; format?: string; allLocations?: boolean; noLocation?: boolean; dispatchMode?: ProviderDispatchMode; force?: boolean }): Promise<void> {
  const client = getClient()
  // Use full ProjectDto (not Array<{name}>) so we can check each
  // project's `locations` per-iteration. `listProjects()` already returns
  // the full DTO including `locations` and `defaultLocation`.
  const projects = await client.listProjects()

  if (projects.length === 0) {
    if (isMachineFormat(opts?.format)) {
      printJson([])
    } else {
      console.log('No projects found.')
    }
    return
  }

  const baseBody: Record<string, unknown> = {}
  if (opts?.provider) {
    const providerInputs = opts.provider.split(',').map(s => s.trim()).filter(Boolean)
    const resolved = providerInputs.flatMap(p => resolveProviderInput(p))
    baseBody.providers = resolved.length > 0 ? resolved : providerInputs
  }
  if (opts?.allLocations) {
    baseBody.allLocations = true
  }
  if (opts?.noLocation) {
    baseBody.noLocation = true
  }
  if (opts?.dispatchMode) {
    baseBody.dispatchMode = opts.dispatchMode
  }
  if (opts?.force) {
    baseBody.force = true
  }

  // `location: string | null` distinguishes the multi-location fan-out
  // rows (one per configured location) from locationless / single-
  // location runs. JSON output gains this field; the table output adds
  // a corresponding LOCATION column. Both are additive — existing JSON
  // consumers that ignore unknown fields keep working.
  const results: Array<{ project: string; runId: string; status: string; location: string | null; error?: string }> = []
  const notStartedProjects: NotStartedProject[] = []

  for (const p of projects) {
    // Per-project body: drop `allLocations` when the project has no
    // locations configured. The API correctly 400s `allLocations: true`
    // on a 0-location project (the flag requests fan-out across a
    // dimension that doesn't exist), but applying that strictly in a
    // multi-project `--all` loop means one mis-configured project takes
    // down the rest of the sweep. We drop the flag locally — the
    // remaining body falls through to a single locationless run, same
    // as `cnry run <project>` would do on the same project — and let
    // the loud 400 surface only when a user explicitly aimed
    // `--all-locations` at a single 0-location project.
    const body: Record<string, unknown> = { ...baseBody }
    if (body.allLocations && p.locations.length === 0) {
      delete body.allLocations
    }

    try {
      // Response shape varies by code path:
      //   - `allLocations: true` + locations present → 207 + RunDto[] (one per location)
      //   - everything else → 201 + RunDto (single run)
      // Normalize to an array so we record one results row per dispatched
      // run. Without this, multi-location projects had their entire fan-out
      // collapsed into `{ runId: undefined, status: undefined }` and
      // displayed as `(failed)` even when every per-location run was queued.
      const response = await client.triggerRun(p.name, body)
      const dispatched = Array.isArray(response) ? response : [response]
      for (const r of dispatched) {
        results.push({
          project: p.name,
          runId: r.id,
          status: r.status,
          location: r.location ?? null,
        })
      }
    } catch (err) {
      const msg = describeError(err)
      results.push({ project: p.name, runId: '', status: 'error', location: null, error: msg })
      notStartedProjects.push({ project: p.name, code: errorCodeFor(err), exitCode: exitCodeFor(err), error: msg })
    }
  }

  const errors = new Map<string, RunErrorDto | null | undefined>()
  const batchWaits = new Map<string, string>()
  if (opts?.wait) {
    const pending = results.filter(r => r.runId && !TERMINAL_STATUSES.has(r.status))
    if (pending.length > 0) {
      const showProgress = !isMachineFormat(opts?.format)
      if (showProgress) process.stderr.write(`Waiting for ${pending.length} run(s)`)
      await Promise.all(pending.map(async (r) => {
        const final = await pollRun(client, r.runId, showProgress)
        r.status = final.status
        errors.set(r.runId, final.error)
        const waiting = batchWaitLine(final)
        if (waiting) batchWaits.set(r.runId, waiting)
      }))
      if (showProgress) process.stderr.write('\n')
    }
  }
  // Only the runs that were dispatched: a project whose trigger failed has no
  // run to wait on. It keeps its `error` row, and its start failure counts
  // toward the exit code with or without --wait.
  const waited: WaitedRun[] | null = opts?.wait
    ? results
      .filter(r => r.runId)
      .map(r => ({ runId: r.runId, status: r.status, project: r.project, location: r.location, error: errors.get(r.runId) }))
    : null
  const notStarted: NotStarted = { projectCount: projects.length, projects: notStartedProjects }

  if (isMachineFormat(opts?.format)) {
    printJson(results)
    throwIfRunAllFailed(notStarted, waited)
    return
  }

  // Show a LOCATION column only when at least one row has a location set
  // — keeps the older single-location-everywhere display clean and adds
  // the column the moment any per-location fan-out happens in the sweep.
  const showLocationColumn = results.some(r => r.location !== null)
  const projectCount = new Set(results.map(r => r.project)).size
  console.log(`Triggered ${results.length} run(s) across ${projectCount} project(s):\n`)
  if (showLocationColumn) {
    console.log('  PROJECT                          LOCATION         RUN ID                                STATUS')
    console.log('  ───────────────────────────────  ───────────────  ────────────────────────────────────  ──────────')
    for (const r of results) {
      const proj = r.project.padEnd(31)
      const loc = (r.location ?? '—').padEnd(15)
      const id = (r.runId || '(failed)').padEnd(36)
      console.log(`  ${proj}  ${loc}  ${id}  ${r.status}`)
    }
  } else {
    console.log('  PROJECT                          RUN ID                                STATUS')
    console.log('  ───────────────────────────────  ────────────────────────────────────  ──────────')
    for (const r of results) {
      const proj = r.project.padEnd(31)
      const id = (r.runId || '(failed)').padEnd(36)
      console.log(`  ${proj}  ${id}  ${r.status}`)
    }
  }
  if (batchWaits.size > 0) console.log('')
  for (const r of results) {
    const waiting = batchWaits.get(r.runId)
    if (waiting) console.log(`  ${r.location ? `${r.project} (${r.location})` : r.project}: ${waiting}`)
  }
  throwIfRunAllFailed(notStarted, waited)
}

export async function cancelRun(project: string, runId?: string, format?: string): Promise<void> {
  const client = getClient()

  // Infer a target only when exactly one run is active, across all kinds.
  let targetId = runId
  if (!targetId) {
    const runs = await client.listRuns(project)
    const activeRuns = runs.filter(r => r.status === 'queued' || r.status === 'running')
    if (activeRuns.length > 1) {
      const candidates = activeRuns.map(({ id, kind, status }) => ({ id, kind, status }))
      throw new CliError({
        code: 'MULTIPLE_ACTIVE_RUNS',
        message: `Multiple active runs found for project "${project}". Specify a run ID.`,
        displayMessage:
          `Error: Multiple active runs found for project "${project}". Specify a run ID.\n`
          + candidates.map(r => `  ${r.id}  ${r.kind}  ${r.status}`).join('\n')
          + `\nTo cancel by ID: canonry run cancel ${project} <run-id>`,
        details: {
          project,
          activeRuns: candidates,
          suggestedCommands: [`canonry run cancel ${project} <run-id>`],
        },
      })
    }
    const active = activeRuns[0]
    if (!active) {
      throw new CliError({
        code: 'NO_ACTIVE_RUN',
        message: `No active run found for project "${project}"`,
        displayMessage:
          `Error: canonry run cancel "${project}" — no active run found (status must be queued or running).\n` +
          `Check run status : canonry status ${project}\n` +
          `To cancel by ID  : canonry run cancel ${project} <run-id>`,
        details: {
          project,
          allowedStatuses: ['queued', 'running'],
          suggestedCommands: [
            `canonry status ${project}`,
            `canonry run cancel ${project} <run-id>`,
          ],
        },
      })
    }
    targetId = active.id
  }

  const result = await client.cancelRun(targetId) as { id: string; status: string }

  if (isMachineFormat(format)) {
    printJson(result)
    return
  }

  console.log(`Run ${result.id} cancelled.`)
}

export async function showRun(id: string, format?: string): Promise<void> {
  const client = getClient()
  const run = await client.getRun(id)

  if (isMachineFormat(format)) {
    printJson(run)
    return
  }

  printRunDetail(run)
}

export async function showRunBrowserDiff(project: string, runId: string): Promise<void> {
  printJson(await getClient().getBrowserDiff(project, runId))
}

export async function listRuns(
  project: string | undefined,
  opts: { format?: string; limit?: number; kind?: string; excludeKind?: string; excludeKinds?: string[]; status?: string; since?: string; until?: string; includeProbe?: boolean } = {},
): Promise<void> {
  const client = getClient()
  const { format, until, includeProbe, ...filters } = opts
  const runs = project === undefined
    ? await client.listAllRuns({ ...filters, includeProbe })
    : await client.listRuns(project, opts.limit, opts.kind, opts.status, opts.excludeKind, opts.excludeKinds, opts.since, until)

  if (format === 'json') {
    printJson(runs)
    return
  } else if (format === 'jsonl') {
    // Prepend `project` (the line loses it when lifted out of the per-project
    // envelope); spread the run last so its own fields win. Probe runs stay in.
    emitJsonl(project === undefined ? runs : runs.map(run => ({ project, ...run })))
    return
  }

  const scope = project === undefined ? 'all accessible projects' : `"${project}"`
  if (runs.length === 0) {
    console.log(`No runs found for ${scope}.`)
    return
  }

  console.log(`Runs for ${scope} (${runs.length}):\n`)
  const projectColumn = project === undefined ? '  PROJECT ID' : ''
  console.log('  ID                                    STATUS      KIND                TRIGGER    CREATED' + projectColumn)
  console.log('  ────────────────────────────────────  ──────────  ──────────────────  ─────────  ───────────────────────')

  for (const run of runs) {
    console.log(
      `  ${run.id}  ${run.status.padEnd(10)}  ${run.kind.padEnd(18)}  ${run.trigger.padEnd(9)}  ${run.createdAt}${project === undefined ? `  ${run.projectId}` : ''}`,
    )
    if ((run.status === RunStatuses.failed || run.status === RunStatuses.partial) && run.error) {
      console.log(`    error: ${formatRunErrorOneLine(run.error)}`)
    }
  }
}

const POLL_TIMEOUT_MS = 10 * 60 * 1000 // 10 minutes

/**
 * Poll until the run is terminal or batch-pending. A batch-pending run stays
 * `running` until its provider batches settle, which can take until their
 * deadline (24 hours by default), so the wait ends there and the caller
 * reports the run as it stands instead of timing out on a healthy run.
 */
async function pollRun(client: ApiClient, runId: string, showProgress = true): Promise<RunDetailDto> {
  const deadline = Date.now() + POLL_TIMEOUT_MS
  for (;;) {
    await new Promise(r => setTimeout(r, 2000))
    if (Date.now() > deadline) {
      throw systemError(`Timed out waiting for run ${runId} after ${POLL_TIMEOUT_MS / 1000}s`, { details: { runId } })
    }
    const run = await client.getRun(runId)
    if (showProgress) process.stderr.write('.')
    if (TERMINAL_STATUSES.has(run.status) || outstandingBatches(run).length > 0) {
      return run
    }
  }
}

/** The provider batches a non-terminal run is waiting on (`submitted` or `ended`). */
function outstandingBatches(run: RunDetailDto): ProviderBatchSummaryDto[] {
  if (TERMINAL_STATUSES.has(run.status)) return []
  return (run.providerBatches ?? []).filter(batch => OUTSTANDING_PROVIDER_BATCH_STATUSES.includes(batch.status))
}

/** What `--wait` prints when it stops at a batch-pending run; null for any other run. */
function batchWaitLine(run: RunDetailDto): string | null {
  const outstanding = outstandingBatches(run)
  if (outstanding.length === 0) return null
  const batches = outstanding.map(batch =>
    `${batch.provider} — ${batch.requestCount} requests, submitted ${batch.submittedAt ?? 'unknown'}, deadline ${batch.deadlineAt}`)
  return `Waiting on provider batch(es): ${batches.join('; ')}; check with canonry run show ${run.id}`
}

export function printRunDetail(run: RunDetailDto): void {
  console.log(`Run: ${run.id}`)
  console.log(`  Status:   ${run.status}`)
  console.log(`  Kind:     ${run.kind}`)
  if (run.trigger) console.log(`  Trigger:  ${run.trigger}`)
  if (run.startedAt) console.log(`  Started:  ${run.startedAt}`)
  if (run.finishedAt) console.log(`  Finished: ${run.finishedAt}`)
  if (run.createdAt) console.log(`  Created:  ${run.createdAt}`)
  const skipped = Object.entries(run.skippedProviders ?? {})
  for (const [provider, streak] of skipped) console.log(`  Skipped:  ${providerAccountStreakLine(provider, streak)}`)
  // A run still going: the engines failing so far, before `error` reports them.
  for (const [provider, failure] of Object.entries(run.providerFailures ?? {})) {
    console.log(`  Failing:  ${provider}: ${failure.failedQueries} ${failure.failedQueries === 1 ? 'query' : 'queries'} failed${failure.stopped ? ', no longer called this run' : ''}. ${failure.message}`)
  }
  if (run.error) {
    if (run.error.message) console.log(`  Error:    ${run.error.message}`)
    const mayBeFilled = mayStillBeFilled(run)
    for (const engine of runEngineFailures(run)) {
      // Its Skipped line above already says why it has no answers.
      if (engine.skipped && run.skippedProviders?.[engine.provider]) continue
      console.log(`  Error (${engine.provider}): ${engine.message}`)
      const remedy = providerFailureRemedy(engine, defaultProviderDisplayName(providerConnectionName(engine.provider)), mayBeFilled ? 'none' : 'check')
      if (remedy) console.log(`    ${remedy}`)
    }
    if (mayBeFilled) console.log(`  Missing answers: \`canonry run completeness ${run.id}\` says whether they can still be filled in.`)
  }
  const batched = Object.keys(run.dispatchModes ?? {}).sort()
  if (batched.length > 0) console.log(`  Dispatch: ${batched.map(provider => `${provider}=batch`).join(', ')} (other providers sync)`)
  if (run.providerBatches && run.providerBatches.length > 0) {
    console.log('\n  Provider batches:')
    for (const batch of run.providerBatches) console.log(`    ${providerBatchLine(batch)}`)
  }
  if (run.usage && run.usage.length > 0) printUsageTable(run.usage)
  if (run.snapshots && run.snapshots.length > 0) {
    console.log(`\n  Snapshots: ${run.snapshots.length}  ${SNAPSHOT_CELL_LEGEND}`)
    let differentSubject = 0
    for (const s of run.snapshots) {
      const modelLabel = s.model ? ` (${s.model})` : ''
      const ruledOut = s.mentionIdentity === MentionIdentities['wrong-subject']
      if (ruledOut) differentSubject++
      console.log(`    [${citationGlyph(s.citationState)}${mentionGlyph(s.answerMentioned)}]  ${s.provider}${modelLabel}  ${s.query}${ruledOut ? '  · different subject' : ''}`)
    }
    if (differentSubject > 0) {
      console.log('  · different subject: the answer uses your name, but sentiment found it is about something else, so it is not counted as mentioned.')
    }
  }
}

/** One line per provider batch, saying plainly whether the run is waiting on it. */
function providerBatchLine(batch: ProviderBatchSummaryDto): string {
  const recorded = `${batch.recordedCount} of ${batch.requestCount} answers recorded`
  const withError = (text: string) => (batch.error ? `${text} (${batch.error})` : text)
  switch (batch.status) {
    case ProviderBatchStatuses.submitting:
      return `submitting provider batch: ${batch.provider} — ${batch.requestCount} requests`
    // The two outstanding statuses: the run stays `running` until they clear.
    case ProviderBatchStatuses.submitted:
    case ProviderBatchStatuses.ended:
      return `waiting on provider batch: ${batch.provider} — ${batch.requestCount} requests, submitted ${batch.submittedAt ?? 'unknown'}, deadline ${batch.deadlineAt}`
    case ProviderBatchStatuses.ingested:
      return withError(`provider batch ${batch.provider}: ingested — ${recorded}`)
    case ProviderBatchStatuses.cancelled:
      return withError(`provider batch ${batch.provider}: cancelled — ${recorded}; the rest are missing and can be filled`)
    case ProviderBatchStatuses.failed:
      return withError(`provider batch ${batch.provider}: rejected by the provider — its ${batch.requestCount} answers ran sync instead`)
    case ProviderBatchStatuses.unknown:
      return withError(`provider batch ${batch.provider}: submit outcome unknown — never resubmitted; its ${batch.requestCount} answers stay missing`)
  }
}

/** Tokens, searches and estimated cost per provider and tier, exactly as the API summed them. */
function printUsageTable(rows: readonly RunUsageSummaryRow[]): void {
  const cost = (row: RunUsageSummaryRow) => row.estimatedCostMicros === null
    ? 'unpriced'
    : `${formatMicros(row.estimatedCostMicros, 'USD', { fractionDigits: 4, showTinyAsLessThan: true })}${row.unpricedAnswers > 0 ? ` (+${row.unpricedAnswers} unpriced)` : ''}`
  const table = rows.map(row => [
    row.provider,
    row.pricingTier,
    row.answers.toLocaleString('en-US'),
    row.inputTokens.toLocaleString('en-US'),
    row.cachedInputTokens.toLocaleString('en-US'),
    row.cacheWriteTokens.toLocaleString('en-US'),
    row.outputTokens.toLocaleString('en-US'),
    row.searchCount.toLocaleString('en-US'),
    cost(row),
  ])
  const header = ['PROVIDER', 'TIER', 'ANSWERS', 'INPUT', 'CACHED', 'CACHE WRITE', 'OUTPUT', 'SEARCHES', 'EST. COST']
  const widths = header.map((title, index) => Math.max(title.length, ...table.map(cells => cells[index]!.length)))
  const line = (cells: readonly string[]) => `    ${cells.map((cell, index) => cell.padEnd(widths[index]!)).join('  ').trimEnd()}`
  console.log('\n  Usage (answers with recorded usage; cost is an estimate):')
  console.log(line(header))
  for (const cells of table) console.log(line(cells))
}

const FILL_POLL_INTERVAL_MS = 3000
// A fill is bounded server-side by the run's 24h window; this only stops a
// client that lost the server from polling forever.
const FILL_POLL_TIMEOUT_MS = 6 * 60 * 60 * 1000

function missingSummary(completeness: RunCompletenessDto): string {
  const parts = Object.entries(completeness.missingByProvider)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([provider, count]) => `${provider} ${count}`)
  return parts.length ? parts.join(', ') : 'none'
}

/** Stored answers per provider by the capture status of their cited pages. An older server sends none. */
function printCapture(completeness: RunCompletenessDto): void {
  const capture = completeness.capture as RunCompletenessDto['capture'] | undefined
  if (!capture) return
  if (capture.answers === 0) {
    console.log('  Cited pages: no stored answers')
    return
  }
  console.log(`  Cited pages captured, of ${capture.answers} stored answers:`)
  for (const entry of capture.byProvider) {
    const counts = [
      [entry.complete, 'complete'], [entry.partial, 'partial'], [entry.failed, 'failed'],
      [entry.unsupported, 'unsupported'], [entry.notRecorded, 'not recorded'],
    ] as const
    console.log(`    ${entry.provider}: ${counts.filter(([count]) => count > 0).map(([count, label]) => `${count} ${label}`).join(', ')}`)
  }
}

function printCompleteness(completeness: RunCompletenessDto): void {
  console.log(`Run: ${completeness.runId}`)
  console.log(`  Status:   ${completeness.status}`)
  if (!completeness.planned) {
    console.log('  Not a measurement-plan run: there are no expected answers to count.')
    printCapture(completeness)
    return
  }
  if (!completeness.readable) {
    console.log("  Answers:  unknown (the run's manifest cannot be read)")
  } else {
    console.log(`  Answers:  ${completeness.executed}/${completeness.expected}`)
    console.log(`  Missing:  ${completeness.missing} (${missingSummary(completeness)})`)
  }
  if (completeness.refusal) console.log(`  Fillable: no. ${completeness.refusal.message}`)
  else if (completeness.missing === 0) console.log('  Fillable: no. Nothing is missing.')
  else console.log(`  Fillable: ${completeness.fillable ? 'yes' : 'not right now (a sweep or another fill is running)'}`)
  const fill = completeness.latestFill
  if (fill) {
    console.log(`  Last fill: ${fill.id} ${fill.status}, ${fill.filled}/${fill.expected} recorded${fill.error ? `. ${fill.error}` : ''}`)
  }
  printCapture(completeness)
}

export async function showRunCompleteness(runId: string, format?: string): Promise<void> {
  const completeness = await getClient().getRunCompleteness(runId)
  if (isMachineFormat(format)) {
    printJson(completeness)
    return
  }
  printCompleteness(completeness)
}

/**
 * Record a partial run's missing answers under the same run id. The run keeps
 * its identity and its place in history, so it never shows up as a second run.
 */
export async function fillRun(runId: string, opts: { providers?: string[]; dryRun?: boolean; wait?: boolean; format?: string } = {}): Promise<void> {
  const client = getClient()
  const response = await client.fillRun(runId, {
    ...(opts.providers?.length ? { providers: opts.providers } : {}),
    ...(opts.dryRun ? { dryRun: true } : {}),
  })

  if (!opts.wait || response.outcome !== 'queued' || !response.fill) {
    if (isMachineFormat(opts.format)) {
      printJson(response)
      return
    }
    if (response.outcome === 'already-complete') console.log(`Run ${runId} is already complete: nothing to fill.`)
    else if (response.outcome === 'dry-run') console.log('Dry run: nothing was queued.')
    else if (response.fill) console.log(`Fill ${response.fill.id} queued: ${response.fill.expected} missing answer(s) (${missingSummary(response.completeness)}).`)
    printCompleteness(response.completeness)
    return
  }

  const fillId = response.fill.id
  const deadline = Date.now() + FILL_POLL_TIMEOUT_MS
  let completeness = response.completeness
  if (!isMachineFormat(opts.format)) {
    process.stderr.write(`Filling ${response.fill.expected} missing answer(s) in run ${runId}`)
  }
  for (;;) {
    await new Promise(resolve => setTimeout(resolve, FILL_POLL_INTERVAL_MS))
    if (Date.now() > deadline) {
      throw new CliError({
        code: 'RUN_FILL_INCOMPLETE',
        message: `Timed out waiting for fill ${fillId}; it may still be running. Check with: canonry run completeness ${runId}`,
        exitCode: EXIT_SYSTEM_ERROR,
        details: { runId, fillId },
      })
    }
    completeness = await client.getRunCompleteness(runId)
    if (!isMachineFormat(opts.format)) process.stderr.write('.')
    // Wait on the run, not only on this attempt: another client may retry
    // after ours ends, and then ours is never the latest fill again. Done once
    // the run is whole, or once no fill for it is still working.
    const latest = completeness.latestFill
    const working = latest !== null && (latest.status === 'queued' || latest.status === 'running')
    if (completeness.status === 'completed' || !working) break
  }
  if (!isMachineFormat(opts.format)) process.stderr.write('\n')

  if (isMachineFormat(opts.format)) printJson(completeness)
  else printCompleteness(completeness)

  if (completeness.status !== 'completed') {
    // Exit 2 means "worth retrying": the gap may be a provider cap that lifts.
    throw new CliError({
      code: 'RUN_FILL_INCOMPLETE',
      message: `Run ${runId} is still ${completeness.status}: ${completeness.missing} answer(s) missing (${missingSummary(completeness)}).`,
      exitCode: EXIT_SYSTEM_ERROR,
      details: { runId, fillId, missing: completeness.missing, missingByProvider: completeness.missingByProvider },
    })
  }
}
