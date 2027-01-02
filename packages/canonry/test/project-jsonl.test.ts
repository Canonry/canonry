import { mockApiClient } from './helpers/mock-api-client.js'
import { describe, expect, it, beforeEach, vi } from 'vitest'
import { captureJsonl, captureLog } from './helpers/command-output.js'
import { projectDtoSchema } from '@canonry/canonry-contracts'

const mockListProjects = vi.fn()
const mockListLocations = vi.fn()
const mockPutProject = vi.fn()
const mockGetProject = vi.fn()
const mockRemoveLocation = vi.fn()

mockApiClient(() => ({
  listProjects: mockListProjects,
  listLocations: mockListLocations,
  putProject: mockPutProject,
  getProject: mockGetProject,
  removeLocation: mockRemoveLocation,
}))

const { listProjects, listLocations, createProject, showProject, removeLocation } = await import('../src/commands/project.js')

const projectA = projectDtoSchema.parse({
  id: 'proj_a',
  name: 'alpha',
  displayName: 'Alpha',
  canonicalDomain: 'alpha.com',
  ownedDomains: [],
  aliases: [],
  country: 'US',
  language: 'en',
  configSource: 'api',
  configRevision: 1,
  tags: [],
  labels: {},
  locations: [],
  defaultLocation: null,
})

const projectB = projectDtoSchema.parse({
  ...projectA,
  id: 'proj_b',
  name: 'bravo',
  displayName: 'Bravo',
  canonicalDomain: 'bravo.com',
})

describe('listProjects --format jsonl', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('emits one self-contained project per line, BARE (global, no tag)', async () => {
    mockListProjects.mockResolvedValue([projectA, projectB])
    const lines = await captureJsonl(() => listProjects('jsonl'))
    expect(lines).toHaveLength(2)
    const records = lines.map(l => JSON.parse(l))
    // Each record self-identifies via name/id — no injected project tag.
    expect(records[0]).toMatchObject({ id: 'proj_a', name: 'alpha', canonicalDomain: 'alpha.com' })
    expect(records[1]).toMatchObject({ id: 'proj_b', name: 'bravo', canonicalDomain: 'bravo.com' })
    // Global records are emitted bare — no `project` envelope tag.
    expect(records[0]).not.toHaveProperty('project')
    expect(records[1]).not.toHaveProperty('project')
  })

  it('emits nothing for an empty project list', async () => {
    mockListProjects.mockResolvedValue([])
    const lines = await captureJsonl(() => listProjects('jsonl'))
    expect(lines).toHaveLength(0)
  })

  it('leaves the --format json branch unchanged (full envelope)', async () => {
    const projects = [projectA, projectB]
    mockListProjects.mockResolvedValue(projects)
    const out = await captureLog(() => listProjects('json'))
    expect(JSON.parse(out)).toEqual(projects)
  })
})

describe('listLocations --format jsonl', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  const locations = [
    { label: 'hq', city: 'Detroit', region: 'MI', country: 'US', timezone: 'America/Detroit' },
    { label: 'west', city: 'Los Angeles', region: 'CA', country: 'US', timezone: 'America/Los_Angeles' },
  ]
  const result = { locations, defaultLocation: 'hq' }

  it('emits one self-contained location per line, tagged with project + isDefault', async () => {
    mockListLocations.mockResolvedValue(result)
    const lines = await captureJsonl(() => listLocations('demo', 'jsonl'))
    expect(lines).toHaveLength(2)
    const records = lines.map(l => JSON.parse(l))
    // isDefault is derived per line by comparing label to the envelope's default.
    expect(records[0]).toMatchObject({ project: 'demo', ...locations[0], isDefault: true })
    expect(records[1]).toMatchObject({ project: 'demo', ...locations[1], isDefault: false })
  })

  it('marks no location default when defaultLocation is null', async () => {
    mockListLocations.mockResolvedValue({ locations, defaultLocation: null })
    const lines = await captureJsonl(() => listLocations('demo', 'jsonl'))
    const records = lines.map(l => JSON.parse(l))
    expect(records.map(r => r.isDefault)).toEqual([false, false])
  })

  it('emits nothing for an empty location list', async () => {
    mockListLocations.mockResolvedValue({ locations: [], defaultLocation: null })
    const lines = await captureJsonl(() => listLocations('demo', 'jsonl'))
    expect(lines).toHaveLength(0)
  })

  it('leaves the --format json branch unchanged (full envelope)', async () => {
    mockListLocations.mockResolvedValue(result)
    const out = await captureLog(() => listLocations('demo', 'json'))
    expect(JSON.parse(out)).toEqual(result)
  })
})

const project = projectDtoSchema.parse({
  id: 'proj-1',
  name: 'demo',
  displayName: 'Demo',
  canonicalDomain: 'demo.com',
  ownedDomains: [],
  aliases: ['Demo'],
  country: 'US',
  language: 'en',
  configSource: 'api',
  configRevision: 1,
  tags: [],
  labels: {},
  createdAt: '2026-04-01T00:00:00.000Z',
  updatedAt: '2026-04-01T00:00:00.000Z',
})

describe('project mutations — jsonl degrades to the json document', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  describe('createProject', () => {
    beforeEach(() => {
      mockPutProject.mockResolvedValue(project)
    })

    it('emits the same document for JSON and JSONL', async () => {
      const base = {
        domain: 'demo.com',
        country: 'US',
        language: 'en',
        displayName: 'Demo',
      }
      const jsonOut = await captureLog(() => createProject('demo', { ...base, format: 'json' }))
      const jsonlOut = await captureLog(() => createProject('demo', { ...base, format: 'jsonl' }))
      expect(jsonlOut).toBe(jsonOut)
      expect(JSON.parse(jsonlOut)).toEqual(project)
    })

    it('no format → human line unchanged', async () => {
      const out = await captureLog(() => createProject('demo', {
        domain: 'demo.com', country: 'US', language: 'en', displayName: 'Demo',
      }))
      expect(out).toBe('Project created: demo (proj-1)')
    })
  })

  describe('showProject (single-object read)', () => {
    beforeEach(() => {
      mockGetProject.mockResolvedValue(project)
    })

    it('emits the same document for JSON and JSONL', async () => {
      const jsonOut = await captureLog(() => showProject('demo', 'json'))
      const jsonlOut = await captureLog(() => showProject('demo', 'jsonl'))
      expect(jsonlOut).toBe(jsonOut)
      expect(JSON.parse(jsonlOut)).toEqual(project)
    })

    it('no format → human text block unchanged', async () => {
      const out = await captureLog(() => showProject('demo', undefined))
      expect(out).toContain('Project: Demo')
      expect(out).toContain('Name:             demo')
      expect(() => JSON.parse(out)).toThrow()
    })

    it('human text exposes a pending stored answer-field recompute', async () => {
      mockGetProject.mockResolvedValue({ ...project, answerFieldsRecompute: 'competitors' })
      const out = await captureLog(() => showProject('demo', undefined))
      expect(out).toContain('Answer fields recompute: competitors')
    })
  })

  describe('removeLocation', () => {
    beforeEach(() => {
      mockRemoveLocation.mockResolvedValue(undefined)
    })

    it('emits the same document for JSON and JSONL', async () => {
      const jsonOut = await captureLog(() => removeLocation('demo', 'hq', 'json'))
      const jsonlOut = await captureLog(() => removeLocation('demo', 'hq', 'jsonl'))
      expect(jsonlOut).toBe(jsonOut)
      expect(JSON.parse(jsonlOut)).toEqual({ project: 'demo', label: 'hq', removed: true })
    })

    it('no format → human line unchanged', async () => {
      const out = await captureLog(() => removeLocation('demo', 'hq', undefined))
      expect(out).toBe('Location removed: hq')
    })
  })
})
