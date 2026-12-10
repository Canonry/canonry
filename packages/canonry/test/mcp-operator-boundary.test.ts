import { expect, it, vi } from 'vitest'
import { resolveEffectiveAuthorization } from '../src/mcp/cli.js'
import { getCanonryMcpTools } from '../src/mcp/server.js'

const internal = ['canonry_logs_list', 'canonry_telemetry_get', 'canonry_telemetry_update', 'canonry_seo_operator_task', 'canonry_seo_operator_reconcile', 'canonry_backlinks_doctor', 'canonry_backlinks_syncs', 'canonry_backlinks_status',
  'canonry_keys_list', 'canonry_users_list', 'canonry_user_invitations', 'canonry_agent_providers', 'canonry_agent_transcript',
  'canonry_cdp_status', 'canonry_cdp_screenshot', 'canonry_backlinks_install', 'canonry_backlinks_prune', 'canonry_backlinks_sync',
]

it('hides internal tools from unknown and customer wildcard credentials', () => {
  for (const scopes of [undefined, ['*'], ['logs.read'], ['*', 'operator']]) {
    const names = getCanonryMcpTools('all', undefined, scopes).map(tool => tool.name)
    for (const name of internal) expect(names).not.toContain(name)
    expect(names).toContain('canonry_projects_list')
  }
})

it('advertises a named write only to principals holding that grant', () => {
  const names = (...grants: string[]) => getCanonryMcpTools('all', undefined, grants).map(tool => tool.name)
  expect(names('write')).not.toContain('canonry_project_create')
  expect(names('projects.write')).toContain('canonry_project_create')
  for (const grant of ['projects.write', '*']) {
    const bound = getCanonryMcpTools('all', undefined, [grant], false, false, { projectBound: true }).map(tool => tool.name)
    expect(bound).not.toContain('canonry_project_create')
    expect(bound).toContain('canonry_project_get')
  }
  expect(names('ads.approve', 'ads.activate')).not.toContain('canonry_ads_disconnect')
  expect(names('ads.write')).toContain('canonry_ads_disconnect')
  expect(names('google-marketing.write')).not.toContain('canonry_gtm_sync')
  expect(names('google-marketing.write', 'google-marketing.read-live')).toContain('canonry_gtm_sync')
})

it('retains read-only narrowing for a host-approved operator', () => {
  const tools = getCanonryMcpTools('read-only', undefined, ['logs.read'], true)
  expect(tools.map(tool => tool.name)).toEqual(expect.arrayContaining(internal.slice(0, 2)))
  expect(tools.every(tool => tool.access === 'read')).toBe(true)
  const accounts = ['canonry_users_list', 'canonry_user_invitations']
  const privateAgent = ['canonry_agent_providers', 'canonry_agent_transcript']
  const granted = (scope: string) => getCanonryMcpTools('stored-only', undefined, [scope], true).map(tool => tool.name)
  for (const name of [...accounts, ...privateAgent]) expect(granted('logs.read')).not.toContain(name)
  expect(granted('users.read')).toEqual(expect.arrayContaining(accounts))
  for (const name of privateAgent) expect(granted('users.read')).not.toContain(name)
  expect(granted('*')).toEqual(expect.arrayContaining([...accounts, ...privateAgent]))
  const stored = getCanonryMcpTools('stored-only', undefined, ['read'], true)
  expect(stored.map(tool => tool.name)).toEqual(expect.arrayContaining([
    'canonry_backlinks_doctor', 'canonry_backlinks_syncs', 'canonry_backlinks_status',
  ]))
})

it('probes operator authority even with --read-only and fails closed on old or unavailable hosts', async () => {
  for (const operator of [undefined, false, true]) {
    const getApiKeySelf = vi.fn().mockResolvedValue({ scopes: ['logs.read'], operator })
    const access = await resolveEffectiveAuthorization({ getApiKeySelf }, 'read-only')
    expect(getApiKeySelf).toHaveBeenCalledOnce()
    expect(access).toMatchObject({ scope: 'read-only', operator: operator === true })
  }
  expect(await resolveEffectiveAuthorization({ getApiKeySelf: vi.fn().mockRejectedValue(new Error('offline')) }, 'all')).toMatchObject({ operator: false })
})
