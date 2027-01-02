import { NOTIFICATION_EVENT_DESCRIPTIONS, notificationEventSchema } from '@canonry/canonry-contracts'
import { it, expect } from 'vitest'
import { captureJsonl, captureLog } from './helpers/command-output.js'
import { listEvents } from '../src/commands/notify.js'

it('listEvents prints every notification event on its own line with its description', async () => {
  const lines = (await captureLog(() => listEvents())).split('\n')
  for (const event of notificationEventSchema.options) {
    const line = lines.find(candidate => candidate.trimStart().startsWith(`${event} `))
    expect(line, event).toBeDefined()
    expect(line!.endsWith(NOTIFICATION_EVENT_DESCRIPTIONS[event]), event).toBe(true)
  }
  // Both AI visibility signals are subscribable, each in both directions.
  for (const event of ['citation.lost', 'citation.gained', 'mention.lost', 'mention.gained']) {
    expect(lines.some(line => line.trimStart().startsWith(`${event} `)), event).toBe(true)
  }
})

it('lists the same complete event catalog as a JSON array and bare JSONL records', async () => {
  const catalog = notificationEventSchema.options.map(event => ({
    event, description: NOTIFICATION_EVENT_DESCRIPTIONS[event],
  }))
  expect(catalog.length).toBeGreaterThan(0)
  const parsed = JSON.parse(await captureLog(() => listEvents('json')))
  expect(parsed).toEqual(catalog)
  const lines = await captureJsonl(() => listEvents('jsonl'))
  expect(lines.map(line => JSON.parse(line))).toEqual(catalog)
  for (const item of parsed) {
    expect(item.event).toMatch(/./)
    expect(item.description).toMatch(/./)
  }
})
