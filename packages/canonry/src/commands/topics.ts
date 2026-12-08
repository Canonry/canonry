import { UNASSIGNED_TOPIC_NAME, type QueryTopicDto, type QueryTopicUpdateRequest } from '@canonry/canonry-contracts'
import { createApiClient } from '../client.js'
import { isMachineFormat } from '../cli-error.js'
import { emitJsonl } from '../cli-output.js'

function queriesLabel(count: number): string {
  return `${count} quer${count === 1 ? 'y' : 'ies'}`
}

function printTopic(topic: QueryTopicDto): void {
  console.log(`  ${topic.name}  (${queriesLabel(topic.queries.length)})${topic.description ? `  ${topic.description}` : ''}`)
  for (const query of topic.queries) console.log(`    ${query}`)
}

/** `canonry topics list <project>`: collection, so jsonl streams one record per topic and one for Unassigned. */
export async function listTopics(project: string, format?: string): Promise<void> {
  const data = await createApiClient().listQueryTopics(project)
  if (format === 'json') {
    console.log(JSON.stringify(data, null, 2))
    return
  }
  if (format === 'jsonl') {
    emitJsonl([
      ...data.topics.map(topic => ({ project: data.project, ...topic })),
      { project: data.project, id: null, name: UNASSIGNED_TOPIC_NAME, queries: data.unassigned },
    ])
    return
  }
  if (data.topics.length === 0) {
    console.log(`No topics for "${project}". Create one with: canonry topics create ${project} <name>`)
  } else {
    console.log(`Topics for "${project}" (${data.topics.length}):\n`)
    for (const topic of data.topics) printTopic(topic)
  }
  console.log(`\n  ${UNASSIGNED_TOPIC_NAME}  (${queriesLabel(data.unassigned.length)})`)
  for (const query of data.unassigned) console.log(`    ${query}`)
}

export async function createTopic(project: string, name: string, description: string | undefined, format?: string): Promise<void> {
  const topic = await createApiClient().createQueryTopic(project, { name, ...(description !== undefined ? { description } : {}) })
  if (isMachineFormat(format)) {
    console.log(JSON.stringify(topic, null, 2))
    return
  }
  console.log(`Created topic "${topic.name}" in "${project}". Add queries with: canonry topics assign ${project} "${topic.name}" <query...>`)
}

export async function updateTopic(project: string, topic: string, patch: QueryTopicUpdateRequest, format?: string): Promise<void> {
  const updated = await createApiClient().updateQueryTopic(project, topic, patch)
  if (isMachineFormat(format)) {
    console.log(JSON.stringify(updated, null, 2))
    return
  }
  console.log(`Updated topic "${updated.name}" in "${project}" (${queriesLabel(updated.queries.length)}).`)
}

export async function deleteTopic(project: string, topic: string, format?: string): Promise<void> {
  const result = await createApiClient().deleteQueryTopic(project, topic)
  if (isMachineFormat(format)) {
    console.log(JSON.stringify(result, null, 2))
    return
  }
  console.log(`Deleted topic "${result.deleted.name}" from "${project}". ${queriesLabel(result.unassigned.length)} returned to ${UNASSIGNED_TOPIC_NAME}; no answers were touched.`)
}

/** `topics assign` (a topic) and `topics unassign` (`null`). */
export async function assignTopic(project: string, topic: string | null, queries: string[], format?: string): Promise<void> {
  const result = await createApiClient().setQueryTopicAssignments(project, topic, queries)
  if (isMachineFormat(format)) {
    console.log(JSON.stringify(result, null, 2))
    return
  }
  const target = result.topic?.name ?? UNASSIGNED_TOPIC_NAME
  console.log(`${queriesLabel(result.changed.length)} moved to ${target}; ${result.unchanged.length} already there.`)
  for (const change of result.changed) console.log(`  ${change.query}  (was ${change.from?.name ?? UNASSIGNED_TOPIC_NAME})`)
}
