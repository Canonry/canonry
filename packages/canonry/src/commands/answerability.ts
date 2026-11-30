import { answerabilityQuerySchema, type AnswerabilityDto, type AnswerabilitySignalDto, type AnswerabilityState } from '@canonry/canonry-contracts'
import { createApiClient } from '../client.js'
import { isMachineFormat, usageError } from '../cli-error.js'
import { emitJsonl } from '../cli-output.js'

export const ANSWERABILITY_USAGE = 'canonry answerability <project> [--from YYYY-MM-DD --to YYYY-MM-DD] [--signal <id>]... [--format json|jsonl]'

const STATE_LABEL: Record<AnswerabilityState, string> = {
  ready: 'ready',
  stale: 'stale',
  failing: 'failing',
  empty: 'empty',
  'not-set-up': 'not set up',
}

function storedLine(item: AnswerabilitySignalDto): string {
  const { stored } = item
  if (stored.from === null || stored.to === null) return 'nothing stored'
  const range = stored.from === stored.to ? stored.from : `${stored.from} to ${stored.to}`
  return stored.unit === 'check' ? `${stored.checks} ${stored.checks === 1 ? 'check' : 'checks'}, ${range}` : `daily, ${range}`
}

function printSignal(item: AnswerabilitySignalDto): void {
  console.log(`  ${item.label}: ${STATE_LABEL[item.state]}`)
  console.log(`    Answers: ${item.answers}`)
  console.log(`    Stored: ${storedLine(item)}`)
  if (item.period) console.log(`    Period: ${item.period.coverage}. ${item.period.note}`)
  if (item.scope) console.log(`    Scope: ${item.scope}`)
  if (item.reason) console.log(`    Why: ${item.reason}`)
  if (item.nextStep) console.log(`    Next: ${item.nextStep}`)
  if (item.state !== 'not-set-up') console.log(`    Read with: ${item.readWith.join(', ')}`)
  for (const caveat of item.caveats) console.log(`    Note: ${caveat}`)
}

export function printAnswerability(result: AnswerabilityDto): void {
  const period = result.period ? ` (${result.period.from} to ${result.period.to})` : ''
  console.log(`Answerability: ${result.project}${period}`)
  const { summary } = result
  console.log(`  Ready: ${summary.ready} · Stale: ${summary.stale} · Failing: ${summary.failing} · Empty: ${summary.empty} · Not set up: ${summary.notSetUp}`)
  for (const item of result.signals) {
    console.log('')
    printSignal(item)
  }
  console.log('')
  console.log(result.notCovered)
}

export async function showAnswerability(project: string, options: { from?: string; to?: string; signals?: string[]; format?: string }): Promise<void> {
  const parsed = answerabilityQuerySchema.safeParse({
    ...(options.from !== undefined ? { from: options.from } : {}),
    ...(options.to !== undefined ? { to: options.to } : {}),
    ...(options.signals !== undefined && options.signals.length > 0 ? { signals: options.signals } : {}),
  })
  if (!parsed.success) {
    throw usageError(`Error: ${parsed.error.issues.map(issue => issue.message).join(' ')}\nUsage: ${ANSWERABILITY_USAGE}`)
  }
  const result = await createApiClient().getAnswerability(project, parsed.data)
  if (options.format === 'jsonl') {
    emitJsonl(result.signals.map(item => ({ project: result.project, requestedPeriod: result.period, ...item })))
    return
  }
  if (isMachineFormat(options.format)) {
    console.log(JSON.stringify(result, null, 2))
    return
  }
  printAnswerability(result)
}
