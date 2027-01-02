import { mockApiClient } from './helpers/mock-api-client.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProjectDto } from '@canonry/canonry-contracts'
import { dispatchRegisteredCommand } from '../src/cli-dispatch.js'

// `qualifiedAliases` is sentiment-only: the aliases the evaluator is told are
// the brand's own names. The CLI sends it only when a qualified-alias flag is
// given, because the server keeps the stored list when the field is omitted.

const mockGetProject = vi.fn()
const mockPutProject = vi.fn()
const mockPatchProject = vi.fn()

mockApiClient(() => ({
  getProject: mockGetProject,
  putProject: mockPutProject,
  patchProject: mockPatchProject,
}))

const { PROJECT_CLI_COMMANDS } = await import('../src/cli-commands/project.js')

const project: ProjectDto = {
  id: 'proj_harborline',
  name: 'harborline',
  displayName: 'Harborline Labs',
  canonicalDomain: 'harborline.example',
  ownedDomains: [],
  aliases: ['HBLNYC', 'HBL NYC', 'Harborline'],
  qualifiedAliases: ['HBLNYC'],
  country: 'US',
  language: 'en',
  configSource: 'api',
  configRevision: 4,
  tags: [],
  labels: {},
  locations: [],
  defaultLocation: null,
  providers: ['openai'],
  providerModels: {},
  providerDispatchModes: {},
  measurement: { marketingHosts: [], brandTerms: [], leadEventNames: ['generate_lead'] },
  autoExtractBacklinks: false,
}

let stdout: string[]

beforeEach(() => {
  vi.clearAllMocks()
  stdout = []
  vi.spyOn(console, 'log').mockImplementation((line: string) => { stdout.push(line) })
  vi.spyOn(console, 'error').mockImplementation(() => {})
  mockGetProject.mockResolvedValue(project)
  mockPatchProject.mockImplementation(async (_name: string, body: Record<string, unknown>) => {
    const { expectedConfigRevision: _revision, ...fields } = body
    return {
      ...project,
      ...fields,
      qualifiedAliases: (body.qualifiedAliases as string[] | undefined) ?? project.qualifiedAliases,
    }
  })
  mockPutProject.mockImplementation(async (_name: string, body: Record<string, unknown>) => ({
    ...project,
    ...body,
    qualifiedAliases: (body.qualifiedAliases as string[] | undefined) ?? project.qualifiedAliases,
  }))
})

afterEach(() => {
  vi.restoreAllMocks()
})

function run(...args: string[]) {
  return dispatchRegisteredCommand(args, 'human', PROJECT_CLI_COMMANDS)
}

function patchBody(): Record<string, unknown> {
  expect(mockPatchProject).toHaveBeenCalledTimes(1)
  return mockPatchProject.mock.calls[0]![1] as Record<string, unknown>
}

function putBody(): Record<string, unknown> {
  expect(mockPutProject).toHaveBeenCalledTimes(1)
  return mockPutProject.mock.calls[0]![1] as Record<string, unknown>
}

describe('canonry project update qualified aliases', () => {
  it('--add-qualified-alias sends the stored list plus the new name, deduped case-insensitively', async () => {
    await run('project', 'update', 'harborline', '--add-qualified-alias', 'HBL NYC', '--add-qualified-alias', 'hblnyc')
    expect(patchBody()).toEqual({ expectedConfigRevision: 4, qualifiedAliases: ['HBLNYC', 'HBL NYC'] })
  })

  it('--remove-qualified-alias sends the stored list without the name', async () => {
    mockGetProject.mockResolvedValue({ ...project, qualifiedAliases: ['HBL NYC', 'HBLNYC'] })
    await run('project', 'update', 'harborline', '--remove-qualified-alias', 'hblnyc')
    expect(patchBody()).toEqual({ expectedConfigRevision: 4, qualifiedAliases: ['HBL NYC'] })
  })

  it('an unrelated update omits the field so the server keeps the stored list', async () => {
    await run('project', 'update', 'harborline', '--country', 'CA')
    expect(patchBody()).toEqual({ expectedConfigRevision: 4, country: 'CA' })
  })

  it('--remove-alias alone omits the field; the server drops the qualification itself', async () => {
    await run('project', 'update', 'harborline', '--remove-alias', 'HBLNYC')
    expect(patchBody()).toEqual({ expectedConfigRevision: 4, aliases: ['HBL NYC', 'Harborline'] })
  })

  it('--remove-alias with a qualified-alias flag drops the removed name instead of echoing it back', async () => {
    await run('project', 'update', 'harborline', '--remove-alias', 'hblnyc', '--add-qualified-alias', 'HBL NYC')
    expect(patchBody()).toEqual({ expectedConfigRevision: 4, aliases: ['HBL NYC', 'Harborline'], qualifiedAliases: ['HBL NYC'] })
  })

  it('--display-name with a qualified-alias flag drops a stored name the new display name spells', async () => {
    mockGetProject.mockResolvedValue({ ...project, aliases: ['HBLNYC', 'HBL NYC', 'Foo Bar'], qualifiedAliases: ['HBLNYC'] })
    await run('project', 'update', 'harborline', '--display-name', 'HBL NYC', '--add-qualified-alias', 'Foo Bar')
    expect(patchBody()).toEqual({ expectedConfigRevision: 4, displayName: 'HBL NYC', qualifiedAliases: ['Foo Bar'] })
  })

  it('reads a project from a server that predates the field as an empty list', async () => {
    const { qualifiedAliases: _omitted, ...legacy } = project
    mockGetProject.mockResolvedValue(legacy)
    await run('project', 'update', 'harborline', '--add-qualified-alias', 'HBL NYC')
    expect(patchBody()).toEqual({ expectedConfigRevision: 4, qualifiedAliases: ['HBL NYC'] })
  })

  it('--add-alias and --add-qualified-alias in one call send both', async () => {
    await run('project', 'update', 'harborline', '--add-alias', 'HBL Studio', '--add-qualified-alias', 'HBL Studio')
    expect(patchBody()).toEqual({ expectedConfigRevision: 4, aliases: ['HBLNYC', 'HBL NYC', 'Harborline', 'HBL Studio'], qualifiedAliases: ['HBLNYC', 'HBL Studio'] })
  })

  it('prints the API response as JSON', async () => {
    await dispatchRegisteredCommand(['project', 'update', 'harborline', '--add-qualified-alias', 'HBL NYC', '--format', 'json'], 'json', PROJECT_CLI_COMMANDS)
    expect(stdout).toHaveLength(1)
    expect(JSON.parse(stdout[0]!)).toEqual({ ...project, qualifiedAliases: ['HBLNYC', 'HBL NYC'] })
  })
})

describe('canonry project create display name', () => {
  it.each([
    { scenario: 'a domain gives its brand name', args: ['--domain', 'summit-roofing.com'], displayName: 'Summit Roofing' },
    { scenario: 'a URL is read as its domain', args: ['--domain', 'https://www.Canonry.ai/pricing'], displayName: 'Canonry' },
    { scenario: 'a label too short to be a brand keeps the domain', args: ['--domain', 'ai.com'], displayName: 'ai.com' },
    { scenario: 'an explicit display name wins', args: ['--domain', 'summit-roofing.com', '--display-name', 'Summit Co'], displayName: 'Summit Co' },
    { scenario: 'without a domain the project name stays', args: [], displayName: 'harbor-site' },
  ])('$scenario', async ({ args, displayName }) => {
    await run('project', 'create', 'harbor-site', ...args)
    expect(putBody()).toMatchObject({ displayName })
  })
})

describe('canonry project create and show qualified aliases', () => {
  it('create --qualified-alias sends the list; create without it omits the field', async () => {
    await run('project', 'create', 'harborline', '--domain', 'harborline.example', '--display-name', 'Harborline Labs', '--alias', 'HBLNYC', '--qualified-alias', 'HBLNYC')
    expect(putBody()).toMatchObject({ aliases: ['HBLNYC'], qualifiedAliases: ['HBLNYC'] })

    mockPutProject.mockClear()
    await run('project', 'create', 'plain', '--domain', 'plain.example', '--alias', 'Plain Co')
    expect(putBody()).not.toHaveProperty('qualifiedAliases')
  })

  it('show prints the qualified line in the label column only when the list is non-empty', async () => {
    await run('project', 'show', 'harborline')
    expect(stdout).toContain('  Qualified:        HBLNYC (sentiment)')
    const aliasesLine = stdout.find(line => line.startsWith('  Aliases:'))!
    expect('  Qualified:        '.length).toBe(aliasesLine.indexOf('HBLNYC'))

    stdout = []
    mockGetProject.mockResolvedValue({ ...project, qualifiedAliases: [] })
    await run('project', 'show', 'harborline')
    expect(stdout.some(line => line.includes('Qualified:'))).toBe(false)

    stdout = []
    const { qualifiedAliases: _omitted, ...legacy } = project
    mockGetProject.mockResolvedValue(legacy)
    await run('project', 'show', 'harborline')
    expect(stdout.some(line => line.includes('Qualified:'))).toBe(false)
  })

  it('show --format json carries the field', async () => {
    await dispatchRegisteredCommand(['project', 'show', 'harborline', '--format', 'json'], 'json', PROJECT_CLI_COMMANDS)
    expect(JSON.parse(stdout.join('\n')).qualifiedAliases).toEqual(['HBLNYC'])
  })
})
