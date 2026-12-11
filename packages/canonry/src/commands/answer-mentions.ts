import type { AnswerMentionsQuery, AnswerMentionsResponse } from '@canonry/canonry-contracts'
import { createApiClient } from '../client.js'
import { isMachineFormat } from '../cli-error.js'
import { emitJsonl, printJson } from '../cli-output.js'

function printCounts(result: Pick<AnswerMentionsResponse, 'brands' | 'observedNames' | 'requestedBrand' | 'answerCount'>) {
  for (const brand of result.brands) {
    const count = brand.answerCount ? `${brand.mentionCount}/${brand.answerCount}` : 'unavailable'
    const unchecked = brand.uncheckedCount ? ` · ${brand.uncheckedCount} unchecked` : ''
    console.log(`  ${brand.name} (${brand.targetKey ?? brand.domain})  ${count}${unchecked}`)
  }
  if (result.requestedBrand) {
    console.log(`  Requested name · ${result.requestedBrand.name}  ${result.requestedBrand.mentionCount}/${result.answerCount}`)
  }
  for (const entry of result.observedNames) {
    console.log(`  Extracted name · ${entry.name}  ${entry.answerCount}/${result.answerCount}`)
  }
}

export async function showAnswerMentions(project: string, query: AnswerMentionsQuery, format?: string) {
  const data = await createApiClient().getAnswerMentions(project, query)
  const { queryClass, marketKey, targetKey, window, queryContains, nextOffset } = data
  if (format === 'jsonl') {
    emitJsonl(data.rows.map(row => ({ project, queryClass, marketKey, targetKey, window, queryContains, nextOffset, ...row })))
    return
  }
  if (isMachineFormat(format)) return printJson(data)
  console.log(`${project} · ${queryClass} queries · ${window} · ${data.answerCount} answers`)
  printCounts(data)
  for (const row of data.rows) {
    console.log(`\n${row.query} · ${row.provider} · ${row.answerCount} answers`)
    printCounts(row)
  }
  if (nextOffset !== null) console.log(`More rows available with --offset ${nextOffset}`)
}
