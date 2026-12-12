import { ProjectSearchTargetCitationStates, type ProjectSearchTargetCitationState, type QueryClass } from '@canonry/canonry-contracts'
import { isMachineFormat } from '../cli-error.js'
import { printJson } from '../cli-output.js'
import { createApiClient } from '../client.js'
import { SNAPSHOT_CELL_LEGEND, citationGlyph, mentionGlyph } from '../snapshot-cell.js'

function cell(state: ProjectSearchTargetCitationState | null, mentioned: boolean | null | undefined): string {
  const citation = state === ProjectSearchTargetCitationStates.unchecked ? '?' : state === null ? '–' : citationGlyph(state)
  return `${citation}${mentionGlyph(mentioned)}`
}

function scopeLabel(scope: { targetKey: string | null; queryClass: QueryClass | null; marketKeys: string[] }): string {
  return [scope.targetKey ?? 'Property unavailable', scope.queryClass ?? 'unclassified', ...scope.marketKeys].join(' · ')
}

export async function listSnapshots(
  project: string,
  query: { limit?: number; offset?: number; location?: string },
  format?: string,
): Promise<void> {
  const page = await createApiClient().getSnapshots(project, query)
  if (isMachineFormat(format)) return printJson(page)
  console.log(`${page.total} stored query snapshots · offset ${query.offset ?? 0}`)
  console.log(SNAPSHOT_CELL_LEGEND)
  if (page.snapshots.some(row => row.measurement)) console.log('? = unchecked sources')
  console.log('    Run  Provider  Location  Query')
  for (const row of page.snapshots) {
    const plan = row.measurement
    const scope = plan ? `  revision ${plan.revision} · ${plan.executionId}` : plan === null ? '  Property attribution unavailable' : ''
    console.log(`${cell(row.citationState, row.answerMentioned)}  ${row.runId}  ${row.provider}  ${row.location ?? '–'}  ${row.query ?? row.queryId ?? '–'}${scope}`)
    for (const target of plan?.targets ?? []) console.log(`    ${cell(target.citationState, target.mentioned)}  ${scopeLabel(target)}`)
  }
}

export async function diffSnapshots(project: string, run1: string, run2: string, format?: string): Promise<void> {
  const result = await createApiClient().getSnapshotDiff(project, run1, run2)
  if (isMachineFormat(format)) return printJson(result)
  console.log(`Run ${result.run1} → ${result.run2}`)
  console.log(SNAPSHOT_CELL_LEGEND)
  if (result.diff.some(row => row.measurement)) console.log('? = unchecked sources. Only matching revision and model series are paired.')
  for (const row of result.diff) {
    const plan = row.measurement
    const first = cell(plan?.run1Unchecked ? ProjectSearchTargetCitationStates.unchecked : row.run1State, row.run1AnswerMentioned)
    const second = cell(plan?.run2Unchecked ? ProjectSearchTargetCitationStates.unchecked : row.run2State, row.run2AnswerMentioned)
    const scope = plan ? `  ${plan.provider} · revision ${plan.revision ?? '–'} · ${plan.executionId ?? '–'} · ${scopeLabel(plan)}` : ''
    console.log(`${first} → ${second}  ${row.query ?? row.queryId ?? '–'}${scope}`)
  }
}
