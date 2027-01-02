import { describe, expect, it } from 'vitest'
import { eq } from 'drizzle-orm'
import { type DatabaseClient, notifications } from '@canonry/canonry-db'
import { startServer } from './helpers/cli-server.js'
import { invokeCli } from './cli-test-utils.js'

// `canonry notify update` end to end: flags -> ApiClient -> PATCH route -> the
// stored webhook. The route's own rules are covered in api-routes; this covers
// the flag mapping and the CLI's own usage errors.
describe('canonry notify update', () => {
  let db: DatabaseClient
  let hookId: string

  startServer(async context => {
    db = context.db
    const { client } = context
    await client.putProject('demo', { displayName: 'Demo', canonicalDomain: 'demo.example', country: 'US', language: 'en' })
    const hook = await client.createNotification('demo', {
      channel: 'webhook',
      url: 'https://8.8.8.8/hook',
      events: ['run.failed', 'citation.gained', 'citation.lost'],
    })
    hookId = hook.id
  }, { providers: { gemini: { apiKey: 'test-key' } } })

  function storedHook() {
    return db.select().from(notifications).where(eq(notifications.id, hookId)).get()!
  }

  it('persists event additions, replacement and removal on the disabled webhook', async () => {
    const result = await invokeCli(['notify', 'update', 'demo', hookId, '--add-events', 'mention.lost, mention.gained', '--disable', '--format', 'json'])

    expect(result.exitCode).toBeUndefined()
    const printed = JSON.parse(result.stdout) as { id: string; events: string[]; enabled: boolean }
    expect(printed).toMatchObject({
      id: hookId,
      events: ['run.failed', 'citation.gained', 'citation.lost', 'mention.lost', 'mention.gained'],
      enabled: false,
    })
    expect(storedHook()).toMatchObject({ config: { events: printed.events }, enabled: false })

    const replaced = await invokeCli(['notify', 'update', 'demo', hookId, '--events', 'mention.lost,mention.gained,run.failed', '--format', 'json'])
    expect(replaced.exitCode).toBeUndefined()
    expect(storedHook()).toMatchObject({ config: { events: ['mention.lost', 'mention.gained', 'run.failed'] }, enabled: false })

    const removed = await invokeCli(['notify', 'update', 'demo', hookId, '--remove-events', 'run.failed'])
    expect(removed.exitCode).toBeUndefined()
    expect(removed.stdout).toContain(`Notification ${hookId} updated for "demo"`)
    expect(removed.stdout).toContain('Events:  mention.lost, mention.gained')
    expect(storedHook()).toMatchObject({ config: { events: ['mention.lost', 'mention.gained'] }, enabled: false })
  })

  it.each([
    ['no change named', ['notify', 'update', 'demo', 'HOOK'], 'name a change'],
    ['--enable with --disable', ['notify', 'update', 'demo', 'HOOK', '--enable', '--disable'], 'not both'],
    ['no webhook id', ['notify', 'update', 'demo', '--enable'], 'notification ID is required'],
  ])('exits 1 on %s without changing the webhook', async (_label, args, message) => {
    const before = storedHook()

    const result = await invokeCli([...args.map(arg => arg === 'HOOK' ? hookId : arg), '--format', 'json'])

    expect(result.exitCode).toBe(1)
    expect(result.stderr).toContain(message)
    expect(storedHook()).toEqual(before)
  })

  it('exits 1 with the server message when the event is unknown', async () => {
    const result = await invokeCli(['notify', 'update', 'demo', hookId, '--add-events', 'mention.changed', '--format', 'json'])

    expect(result.exitCode).toBe(1)
    expect(result.stderr).toContain('Invalid event(s): mention.changed')
    expect(storedHook().config.events).toEqual(['run.failed', 'citation.gained', 'citation.lost'])
  })
})
