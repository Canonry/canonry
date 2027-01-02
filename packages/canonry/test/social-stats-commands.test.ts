import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { beforeEach, expect, onTestFinished, test, vi } from 'vitest'
import type { SocialStatsConnectResponse, SocialStatsPostsResponse } from '@canonry/canonry-contracts'
import { mockApiClient } from './helpers/mock-api-client.js'

const api = { socialStatsConnect: vi.fn(), socialStatsSync: vi.fn(), socialStatsPosts: vi.fn() }
mockApiClient(() => api)

const { dispatchRegisteredCommand } = await import('../src/cli-dispatch.js')
const { SOCIAL_STATS_CLI_COMMANDS } = await import('../src/cli-commands/social-stats.js')

let logs: string[]
beforeEach(() => {
  logs = []
  const log = vi.spyOn(console, 'log').mockImplementation((...parts: unknown[]) => { logs.push(parts.join(' ')) })
  onTestFinished(() => log.mockRestore())
  for (const mock of Object.values(api)) mock.mockReset()
})

const run = (...args: string[]) => dispatchRegisteredCommand(['social-stats', ...args], 'text', SOCIAL_STATS_CLI_COMMANDS)
const ACCOUNT = ['--platform', 'facebook', '--account-id', '111']

test('connect sends the key from a file and never prints it, even when the file is wrong', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'social-stats-cli-'))
  onTestFinished(() => fs.rmSync(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'page.json')
  fs.writeFileSync(file, JSON.stringify({ accessToken: 'synthetic-key' }))
  api.socialStatsConnect.mockResolvedValue({ connection: {
    platform: 'facebook', accountId: '111', accountName: 'Harbor Page', targetKey: 'harbor', connectedAt: '', updatedAt: '', lastSync: null, lastReadAt: null, posts: 0,
  } } satisfies SocialStatsConnectResponse)
  await run('connect', 'site', ...ACCOUNT, '--target-key', 'harbor', '--credentials-file', file)
  expect(api.socialStatsConnect).toHaveBeenCalledWith('site', { platform: 'facebook', accountId: '111', targetKey: 'harbor', credentials: { accessToken: 'synthetic-key' } })
  expect(logs).toEqual(['Connected Harbor Page (Facebook, 111) to site.', '  Property:   harbor', '  Last sync:  never', '  Posts:      0', '  Next: canonry social-stats sync site'])

  fs.writeFileSync(file, '{"accessToken": ["synthetic-key"]}')
  const error = await run('connect', 'site', ...ACCOUNT, '--credentials-file', file).catch((caught: unknown) => caught)
  expect(error).toMatchObject({ code: 'CLI_USAGE_ERROR' })
  expect(JSON.stringify(error) + logs.join()).not.toContain('synthetic-key')
})

test('sync and posts forward their filters, and a number the platform did not give prints as a dash', async () => {
  api.socialStatsSync.mockResolvedValue({ syncs: [] })
  await run('sync', 'site', ...ACCOUNT, '--days', '30')
  expect(api.socialStatsSync).toHaveBeenCalledWith('site', { platform: 'facebook', accountId: '111', days: 30 })

  const reading = (date: string, views: number | null) => ({ date, readAt: `${date}T09:00:00.000Z`, metrics: { views, viewers: 8, clicks: 0, reactions: 1, comments: 0, shares: null } })
  const latest = reading('2026-12-11', 1239)
  api.socialStatsPosts.mockResolvedValue({ total: 1, posts: [{
    platform: 'facebook', accountId: '111', postId: 'a', publishedAt: '2026-12-09T15:00:00.000Z', url: 'https://www.facebook.com/a', text: 'Winter\nhours', latest, readings: [reading('2026-12-10', null), latest],
  }] } satisfies SocialStatsPostsResponse)
  await run('posts', 'site', '--start', '2026-12-01', '--end', '2026-12-31', '--limit', '5', '--history')
  expect(api.socialStatsPosts).toHaveBeenCalledWith('site', { startDate: '2026-12-01', endDate: '2026-12-31', limit: '5', history: 'true' })
  expect(logs.slice(-4)).toEqual([
    '\n2026-12-09  Winter hours',
    '  https://www.facebook.com/a',
    '  2026-12-10  views — · viewers 8 · clicks 0 · reactions 1 · comments 0 · shares —',
    '  2026-12-11  views 1,239 · viewers 8 · clicks 0 · reactions 1 · comments 0 · shares —',
  ])
})
