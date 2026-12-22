import {
  AiVisibilitySetupBlockers,
  ProjectSetupNextActions,
  ProviderNames,
  SITE_AUDIT_ONBOARDING_PAGE_LIMIT,
  SchedulableRunKinds,
  SetupTrackStates,
  checkWorthRepeating,
  defaultProviderDisplayName,
  engineHoldNote,
  formatSiteAuditPageBudget,
  missingAnswersRetry,
  newCheckHelps,
  agentReadinessDiagnosticLines,
  providerConnectionName,
  providerFailureRemedy,
  scanWorthRepeating,
  shellQuote,
  siteAuditRunPhaseSchema,
  timeZoneOrUtc,
  weeklyRecurrenceFrom,
  type AgentReadinessSetupTrack,
  type AiVisibilitySetupBlocker,
  type AiVisibilitySetupTrack,
  type ObservedQueryCounts,
  type ProjectSetupDto,
  type SetupTrackSchedule,
  type SetupTrackState,
} from '@canonry/canonry-contracts'
import { createApiClient } from '../client.js'
import { isMachineFormat } from '../cli-error.js'
import { printJson } from '../cli-output.js'
import { formatNextRun } from './schedule.js'

const TRACK_STATE_LABELS: Readonly<Record<SetupTrackState, string>> = {
  [SetupTrackStates.not_started]: 'Not started',
  [SetupTrackStates.queued]: 'Queued',
  [SetupTrackStates.running]: 'Running',
  [SetupTrackStates.completed]: 'Complete',
  [SetupTrackStates.partial]: 'Partial results',
  [SetupTrackStates.failed]: 'Failed',
  [SetupTrackStates.cancelled]: 'Cancelled',
}

const TRACK_NAME_WIDTH = 'Agent Readiness'.length + 3

/** `canonry project setup <project>`: the setup tracker the dashboard shows, from one server read. */
export async function showProjectSetup(name: string, format?: string): Promise<void> {
  const setup = await createApiClient().getProjectSetup(name)
  if (isMachineFormat(format)) {
    printJson(setup)
    return
  }
  for (const line of projectSetupLines(setup)) console.log(line)
}

function projectSetupLines(setup: ProjectSetupDto): string[] {
  const { agentReadiness, aiVisibility } = setup.tracks
  const brand = setup.project.displayName ?? setup.project.name
  const project = setup.project.name
  const rows: Array<{ name: string; state: SetupTrackState; lines: string[] }> = [
    { name: 'Agent Readiness', state: agentReadiness.state, lines: [
      ...agentReadinessLines(agentReadiness),
      ...repeatLines(project, SchedulableRunKinds['site-audit'], agentReadiness, weeklyScanOffer(agentReadiness)),
    ] },
    { name: 'AI Visibility', state: aiVisibility.state, lines: [
      ...aiVisibilityLines(aiVisibility, project),
      ...repeatLines(project, SchedulableRunKinds['answer-visibility'], aiVisibility,
        checkWorthRepeating(aiVisibility) ? weeklyCheckOffer(aiVisibility) : null),
    ] },
  ]
  const badgeWidth = Math.max(...rows.map(row => TRACK_STATE_LABELS[row.state].length)) + 3
  const continuation = ' '.repeat(2 + TRACK_NAME_WIDTH + badgeWidth)
  return [
    `${brand} (${setup.project.canonicalDomain})${setup.complete ? ' · setup complete' : ''}`,
    ...rows.flatMap(row => row.lines.map((line, index) => index === 0
      ? `  ${row.name.padEnd(TRACK_NAME_WIDTH)}${TRACK_STATE_LABELS[row.state].padEnd(badgeWidth)}${line}`
      : `${continuation}${line}`)),
    `Next: ${nextStep(setup)}`,
  ]
}

/**
 * What a track says about repeating it: when its schedule runs next, how to
 * turn a paused one back on, or the command that repeats it weekly, with what
 * each run does said first (`offer`, null when there is nothing to repeat). A
 * schedule someone made meanwhile is never replaced by that command. Nothing
 * while the track runs, or from a server that does not say what repeats.
 */
function repeatLines(
  projectName: string,
  kind: 'answer-visibility' | 'site-audit',
  { state, schedule }: { state: SetupTrackState; schedule?: SetupTrackSchedule | null },
  offer: string | null,
): string[] {
  if (schedule === undefined || state === SetupTrackStates.queued || state === SetupTrackStates.running) return []
  const isScan = kind === SchedulableRunKinds['site-audit']
  const target = `${shellQuote(projectName)}${isScan ? ` --kind ${kind}` : ''}`
  if (schedule === null) {
    if (offer === null) return []
    const timezone = timeZoneOrUtc(Intl.DateTimeFormat().resolvedOptions().timeZone)
    const { everyDays, startDate, time } = weeklyRecurrenceFrom(new Date(), timezone)
    // The first scan checks links; a repeat that did not would read as links nobody checked.
    return [`Repeat weekly, ${offer}: cnry schedule set ${target} --create-only --every-days ${everyDays} --start-date ${startDate} --at ${time} --timezone ${shellQuote(timezone)}${isScan ? ' --check-dead-links' : ''}`]
  }
  if (!schedule.enabled) return [`Repeat paused. Turn it on: cnry schedule enable ${target}`]
  return [`Repeats. Next ${isScan ? 'scan' : 'check'}: ${schedule.nextRunAt ? formatNextRun(schedule.nextRunAt, schedule.timezone) : 'none planned'}`]
}

function agentReadinessLines(track: AgentReadinessSetupTrack): string[] {
  switch (track.state) {
    case SetupTrackStates.not_started:
      return [`Reads up to ${SITE_AUDIT_ONBOARDING_PAGE_LIMIT} public pages. No AI engine needed.`]
    case SetupTrackStates.queued:
      return ['Waiting to start']
    case SetupTrackStates.running: {
      const progress = track.progress
      if (progress?.phase === siteAuditRunPhaseSchema.enum.checking) {
        return [`Checking pages · ${progress.pagesChecked}${progress.pageLimit === null ? '' : ` of up to ${progress.pageLimit}`}`]
      }
      return [`Finding pages${progress?.pagesFound == null ? '' : ` · ${progress.pagesFound} found`}`]
    }
    case SetupTrackStates.completed:
    case SetupTrackStates.partial: {
      const score = track.result?.score == null
        ? 'No page was scored.'
        : `Score ${track.result.score}/100 · ${track.result.pagesScored} ${track.result.pagesScored === 1 ? 'page' : 'pages'} scored`
      return [score, ...agentReadinessDiagnosticLines(track)]
    }
    case SetupTrackStates.failed:
      return [`The scan did not finish.${track.error ? ` ${track.error}` : ''}`]
    case SetupTrackStates.cancelled:
      return ['The scan was cancelled.']
  }
}

function blockerLine(blocker: AiVisibilitySetupBlocker): string {
  switch (blocker) {
    case AiVisibilitySetupBlockers.no_engine:
      return 'Needs an AI engine.'
    case AiVisibilitySetupBlockers.no_queries:
      return 'Add queries to check.'
    case AiVisibilitySetupBlockers.plan_unpublished:
      return 'Publish the Advanced Measurement plan before running a check.'
    case AiVisibilitySetupBlockers.engines_failing:
      return 'Every AI engine it would ask keeps failing on its account.'
  }
}

function answersText(count: number): string {
  return `${count} ${count === 1 ? 'answer' : 'answers'}`
}

/** The tracked queries, each class counted on its own. */
function trackedQueriesLine(queries: AiVisibilitySetupTrack['queries']): string {
  const classes = [`${queries.nonBrand} non-brand`, `${queries.branded} branded`]
  if (queries.unclassified > 0) classes.push(`${queries.unclassified} without a class`)
  return `${queries.total} ${queries.total === 1 ? 'query' : 'queries'} tracked: ${classes.join(', ')}`
}

/** One population's mentioned and cited counts, each over its own denominator. */
function signalCounts(counts: ObservedQueryCounts): string {
  if (counts.totalQueries === 0) return 'none in this check'
  const citedTotal = counts.totalQueries - (counts.citationNotMeasuredQueries ?? 0)
  const cited = citedTotal === 0 ? 'citations not measured' : `cited in ${counts.citedQueries} of ${citedTotal}`
  return `mentioned in ${counts.mentionedQueries} of ${counts.totalQueries}, ${cited}`
}

function resultLines(result: NonNullable<AiVisibilitySetupTrack['result']>, isBaseline: boolean): string[] {
  // The latest check is the baseline only when the server names it so, as the dashboard says.
  const lines = [`${isBaseline ? 'Baseline' : 'Latest check'} · ${answersText(result.answers)} from ${result.engines} ${result.engines === 1 ? 'engine' : 'engines'}`]
  if (result.queryCountsByClass) {
    // Branded and non-brand never share a denominator: each is its own line.
    lines.push(`Non-brand queries: ${signalCounts(result.queryCountsByClass.nonBrand)}`)
    lines.push(`Branded queries: ${signalCounts(result.queryCountsByClass.branded)}`)
    if (result.queryCountsByClass.unclassifiedQueries > 0) {
      const unclassified = result.queryCountsByClass.unclassifiedQueries
      lines.push(`${unclassified} ${unclassified === 1 ? 'query' : 'queries'} without a class, counted in neither`)
    }
  } else if (result.queryCounts) {
    lines.push(`All queries, pooled (no query has a class): ${signalCounts(result.queryCounts)}`)
  }
  return lines
}

function failureLines(track: AiVisibilitySetupTrack): string[] {
  return Object.entries(track.providerFailures ?? {}).map(([engine, failure]) =>
    `${engine}: ${failure.failedQueries} ${failure.failedQueries === 1 ? 'query' : 'queries'} failed${failure.stopped ? ', so this check stopped asking it' : ''}. ${failure.message}`)
}

/** How much one weekly scan reads, null when there is nothing to repeat or the server does not say. */
function weeklyScanOffer(track: AgentReadinessSetupTrack): string | null {
  if (track.schedulePageLimit === undefined || !scanWorthRepeating(track)) return null
  return `scanning ${track.schedulePageLimit === null ? 'the' : 'up to'} ${formatSiteAuditPageBudget(track.schedulePageLimit)}`
}

/** What one weekly check asks, and whether it uses an account the operator pays for. A measurement plan's own size is known here only by what the last check saved. */
function weeklyCheckOffer(track: AiVisibilitySetupTrack): string {
  const engines = track.engines.join(', ')
  const asks = track.mode === 'advanced'
    ? `running your measurement plan on ${engines} (${answersText(track.result?.answers ?? 0)} last time)`
    : `asking ${engines} your ${track.queries.total} ${track.queries.total === 1 ? 'query' : 'queries'}`
  return `${asks}${track.engines.some(engine => engine !== ProviderNames.local) ? ', using your provider account' : ''}`
}

/**
 * Each failed engine's message, then what to do about it, unless answers being
 * added now may settle that. The account belongs to the connection, so a routed
 * model names OpenRouter, not the model.
 */
function failedEngineLines(track: AiVisibilitySetupTrack): string[] {
  const retry = missingAnswersRetry(track)
  return (track.failedEngines ?? []).flatMap((engine) => {
    const advice = track.filling ? [] : [
      providerFailureRemedy(engine, defaultProviderDisplayName(providerConnectionName(engine.provider)), retry),
      engineHoldNote(engine, retry),
    ]
    return [`${engine.provider}: ${engine.message}`, ...advice.filter(line => line !== null)]
  })
}

/** How a check's missing answers are collected: being added now, the command that adds them, and a new check, which calls an engine on hold only when forced to. A completed check misses none. */
function retryLines(track: AiVisibilitySetupTrack, project: string): string[] {
  if (track.runId === null || track.state === SetupTrackStates.completed) return []
  const run = shellQuote(track.runId)
  if (track.filling) return [`The missing answers are being added now. See how far it is: cnry run completeness ${run}`]
  const { blockedBy } = track
  const check = `cnry run ${shellQuote(project)}${track.runIds.length > 1 ? ' --all-locations' : ''}`
  const fills = missingAnswersRetry(track) === 'fill'
  const helps = newCheckHelps(track)
  const lines = fills ? [`Fill in the missing answers: cnry run fill ${run}`] : []
  if (blockedBy && (helps || !fills)) lines.push(blockerLine(blockedBy))
  else if (helps) lines.push(`${fills ? 'Or run the whole check again' : 'Run the check again'}: ${check}`)
  // A hold is the only thing a forced check gets past.
  const onHold = blockedBy ? blockedBy === AiVisibilitySetupBlockers.engines_failing : !helps && !!track.failedEngines?.length
  if (onHold && !fills) lines.push(`Run the check without waiting: ${check} --force`)
  return lines
}

function aiVisibilityLines(track: AiVisibilitySetupTrack, project: string): string[] {
  switch (track.state) {
    case SetupTrackStates.not_started:
      if (track.blockedBy) return [blockerLine(track.blockedBy)]
      return [track.engines.length > 0 ? `Ready to ask ${track.engines.join(', ')}` : 'Ready to check', trackedQueriesLine(track.queries)]
    case SetupTrackStates.queued:
      return ['Waiting to start', ...failureLines(track)]
    case SetupTrackStates.running: {
      const saved = track.progress?.answersSaved ?? 0
      const planned = track.progress?.answersPlanned ?? null
      const engines = track.engines.length > 0 ? `Asking ${track.engines.join(', ')}` : 'Asking engines'
      return [
        planned === null
          ? `${engines} · ${answersText(saved)} saved`
          : `${engines} · ${saved} of ${planned} ${planned === 1 ? 'answer' : 'answers'} saved`,
        ...failureLines(track),
      ]
    }
    case SetupTrackStates.completed:
    case SetupTrackStates.partial:
      return [
        ...(track.result ? resultLines(track.result, track.runId !== null && track.runId === track.baselineRunId) : ['Result unavailable']),
        ...failedEngineLines(track),
        ...(track.error ? [track.error] : []),
        ...retryLines(track, project),
      ]
    case SetupTrackStates.failed: {
      const engines = failedEngineLines(track)
      return [
        // Its one line repeats what its engines say.
        engines.length > 0 || !track.error ? 'The check did not finish.' : `The check did not finish. ${track.error}`,
        ...engines,
        ...retryLines(track, project),
      ]
    }
    case SetupTrackStates.cancelled:
      return ['The check was cancelled.', ...(track.blockedBy ? [blockerLine(track.blockedBy)] : [])]
  }
}

/** The CLI command for the server's next action. */
function nextStep(setup: ProjectSetupDto): string {
  const project = shellQuote(setup.project.name)
  const scan = `cnry agent-readiness run ${project} --max-pages ${SITE_AUDIT_ONBOARDING_PAGE_LIMIT}`
  const aiVisibility = setup.tracks.aiVisibility
  switch (setup.nextAction) {
    case ProjectSetupNextActions.run_agent_readiness:
      return `run the Agent Readiness audit scan: ${scan}`
    case ProjectSetupNextActions.retry_agent_readiness:
      return `run the audit scan again: ${scan}`
    case ProjectSetupNextActions.connect_engine:
      return 'connect an AI engine: cnry settings provider <name> --api-key <key>'
    case ProjectSetupNextActions.add_queries:
      return `add queries: cnry query add ${project} "<query>"`
    case ProjectSetupNextActions.publish_plan:
      return `publish the Advanced Measurement draft: cnry measurement-plan advanced ${project} draft-action <json>, with action "publish"`
    case ProjectSetupNextActions.run_ai_visibility:
      return `run the AI Visibility check: cnry run ${project} (\`cnry run preview ${project}\` shows what it will ask)`
    case ProjectSetupNextActions.repair_ai_visibility:
      return aiVisibility.state === SetupTrackStates.failed && aiVisibility.runId
        ? `see why the check failed and fix it: cnry run show ${shellQuote(aiVisibility.runId)}`
        : 'fix the failing engine\'s key, access or billing, then save it: cnry settings provider <name> --api-key <key>'
    case ProjectSetupNextActions.wait:
      return `wait for the work in progress, then check again: cnry project setup ${project}`
    case ProjectSetupNextActions.open_project:
      return `read the results: cnry overview ${project}`
  }
}
