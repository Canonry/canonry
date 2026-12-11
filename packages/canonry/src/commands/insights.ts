import type { InsightDto } from '@canonry/canonry-contracts'
import { createApiClient } from '../client.js'
import { isMachineFormat } from '../cli-error.js'
import { emitJsonl, printJson } from '../cli-output.js'

export async function listInsights(
  project: string,
  opts: { dismissed?: boolean; runId?: string; type?: string; severity?: string; limit?: number; format?: string },
): Promise<void> {
  const client = createApiClient()
  const insights = await client.getInsights(project, {
    dismissed: opts.dismissed,
    runId: opts.runId,
    type: opts.type,
    severity: opts.severity,
    limit: opts.limit,
  })

  if (opts.format === 'json') {
    printJson(insights)
    return
  }

  if (opts.format === 'jsonl') {
    // One self-contained insight per line. Each line carries `project` (the
    // arg this handler received) so a line lifted out of the array still says
    // which project it describes; the insight's own fields spread last and win.
    emitJsonl(insights.map(insight => ({ project, ...insight })))
    return
  }

  if (insights.length === 0) {
    console.log('No insights found.')
    return
  }

  printInsights(insights)
}

export async function getInsight(project: string, id: string, format?: string): Promise<void> {
  const insight = await createApiClient().getInsight(project, id)
  if (isMachineFormat(format)) return printJson(insight)
  printInsights([insight])
}

function printInsights(insights: InsightDto[]): void {
  for (const insight of insights) {
    const severity = insight.severity.toUpperCase().padEnd(8)
    const dismissed = insight.dismissed ? ' [dismissed]' : ''
    console.log(`${severity} ${insight.type.padEnd(12)} ${insight.title}${dismissed}`)
    if (insight.recommendation) {
      console.log(`         Action: ${insight.recommendation.action}${insight.recommendation.target ? ` → ${insight.recommendation.target}` : ''}`)
      console.log(`         Reason: ${insight.recommendation.reason}`)
    }
    if (insight.cause) {
      console.log(`         Cause: ${insight.cause.cause}${insight.cause.competitorDomain ? ` (${insight.cause.competitorDomain})` : ''}`)
    }
    console.log('')
  }
}

export async function dismissInsight(
  project: string,
  id: string,
  opts: { format?: string },
): Promise<void> {
  const client = createApiClient()
  const result = await client.dismissInsight(project, id)

  if (isMachineFormat(opts.format)) {
    printJson(result)
    return
  }

  console.log(`Insight ${id} dismissed.`)
}
