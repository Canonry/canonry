import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createTestDatabase } from '../../db/test/fixture.js'
import { measurementPlans, measurementPlanVersions, projects, queries, type DatabaseClient } from '@canonry/canonry-db'
import { aeroProjectShape } from '../src/agent/project-shape.js'
import { buildAeroStateTools } from '../src/agent/tools.js'
import { buildSkillDocTools } from '../src/agent/skill-tools.js'
import type { ApiClient } from '../src/client.js'
import { MAX_VISIBLE_TOOLS } from '../src/agent/runtime.js'
import { canonryMcpTools } from '../src/mcp/tool-registry.js'

describe('aeroProjectShapePrompt', () => {
  let tmpDir: string
  let db: DatabaseClient

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-project-shape-'))
    db = createTestDatabase(path.join(tmpDir, 'test.db'))
    const now = new Date().toISOString()
    db.insert(projects).values({
      id: 'proj_acme', name: 'acme', displayName: 'acme', canonicalDomain: 'acme.example.com', country: 'US', language: 'en', createdAt: now, updatedAt: now,
    }).run()
  })

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it('describes a Simple project by its tracked queries', () => {
    const now = new Date().toISOString()
    for (const [id, query] of [['q1', 'best dentist'], ['q2', 'emergency dentist']]) {
      db.insert(queries).values({ id, projectId: 'proj_acme', query, createdAt: now }).run()
    }
    const shape = aeroProjectShape(db, 'proj_acme')

    expect(shape.prompt).toContain('a Simple project with 2 tracked queries and no measurement plan')
    expect(shape.prompt).toContain('canonry_visibility_report')
    expect(shape.pinned).toEqual(['canonry_visibility_report'])
  })

  it('describes an Advanced portfolio by its Properties, groups and classed queries, and pins the tools it names', () => {
    const now = new Date().toISOString()
    const plan = {
      schemaVersion: 2,
      targets: [{ stableKey: 'harbor' }, { stableKey: 'bayside' }, { stableKey: 'cedar' }],
      groups: [{ stableKey: 'metro' }, { stableKey: 'market-a', parentGroupKey: 'metro' }, { stableKey: 'market-b', parentGroupKey: 'metro' }],
      assignments: [
        { targetKey: 'harbor', queryId: 'b1', queryClass: 'branded' },
        { targetKey: 'bayside', queryId: 'b2', queryClass: 'branded' },
        // One non-brand query shared by two Properties counts once.
        { targetKey: 'harbor', queryId: 'n1', queryClass: 'non-brand' },
        { targetKey: 'bayside', queryId: 'n1', queryClass: 'non-brand' },
        { targetKey: 'cedar', queryId: 'n2', queryClass: 'non-brand' },
      ],
    }
    db.insert(measurementPlanVersions).values({
      id: 'v7', projectId: 'proj_acme', revision: 7, canonicalJson: JSON.stringify(plan), checksum: 'c', schemaVersion: 2, createdAt: now,
    }).run()
    db.insert(measurementPlans).values({ projectId: 'proj_acme', activeVersionId: 'v7', createdAt: now, updatedAt: now }).run()

    const shape = aeroProjectShape(db, 'proj_acme')
    expect(shape.prompt).toContain('an Advanced Measurement portfolio (plan revision 7) with 3 Properties in 3 groups (1 top-level, 2 nested), 2 branded and 2 non-brand queries')
    expect(shape.prompt).toContain('never pool branded and non-brand')
    // Grounding rules the benchmark showed a cheaper model needs spelled out.
    for (const rule of ['mentionWithinNoise, citationWithinNoise', 'Quote every coverage figure with its counts', 'ownDomainAnswers', 'Property names often carry the brand']) {
      expect(shape.prompt).toContain(rule)
    }
    // Every tool the prompt tells Aero to start with is pinned visible.
    for (const tool of shape.pinned) expect(shape.prompt).toContain(tool)
    expect(shape.pinned).toContain('canonry_measurement_portfolio_summary')
    expect(shape.pinned).toContain('canonry_analytics_sources')
    // The reads for completeness and for names given instead across the
    // portfolio are pinned too, so the routes below never meet "not found".
    expect(shape.pinned).toEqual(expect.arrayContaining([
      'canonry_measurement_data_quality',
      'canonry_run_completeness',
      'canonry_competitor_landscape',
    ]))
    // Reading rules for the portfolio summary: markets come from the tools,
    // names given instead are answer text, denominators are answers, ties are
    // not ranks, and sources are read per class and run.
    expect(shape.prompt).toContain('Group Properties only by the metro and submarkets the tools return')
    expect(shape.prompt).toContain('written in the answer text, not cited')
    expect(shape.prompt).toContain('Denominators count answers (queries x engines)')
    expect(shape.prompt).toContain('zero mentions and zero citations')
    expect(shape.prompt).toContain('tiedAtWeakest.count')
    expect(shape.prompt).toContain('propertiesNeverMentioned')
    expect(shape.prompt).not.toContain('give tiedAtWeakest.byMetro')
    expect(shape.prompt).toContain('canonry_measurement_plan_get is plan structure with no metrics')
    expect(shape.prompt).not.toContain('—')
  })

  it('routes each Advanced question kind to the read that answers it', () => {
    const now = new Date().toISOString()
    const plan = {
      schemaVersion: 2,
      targets: [{ stableKey: 'harbor' }, { stableKey: 'bayside' }],
      groups: [{ stableKey: 'metro' }],
      assignments: [{ targetKey: 'harbor', queryId: 'n1', queryClass: 'non-brand' }],
    }
    db.insert(measurementPlanVersions).values({
      id: 'v2', projectId: 'proj_acme', revision: 2, canonicalJson: JSON.stringify(plan), checksum: 'c', schemaVersion: 2, createdAt: now,
    }).run()
    db.insert(measurementPlans).values({ projectId: 'proj_acme', activeVersionId: 'v2', createdAt: now, updatedAt: now }).run()

    const { prompt } = aeroProjectShape(db, 'proj_acme')
    const route = (question: string) => prompt.split('\n').find(line => line.startsWith(`- ${question}`)) ?? ''
    // Completeness is read from expected/executed/missing, never a run status.
    expect(route('Is the sweep complete')).toContain('canonry_measurement_data_quality')
    expect(route('Is the sweep complete')).toContain('canonry_run_completeness')
    expect(route('Is the sweep complete')).toContain('expected, executed and missing')
    expect(route('Is the sweep complete')).toContain('A Healthy run status and canonry_doctor are not completeness checks')
    // Portfolio-wide names come from the landscape on the latest sweep, not from a few weak rows.
    expect(route('Which names answers give instead')).toContain('canonry_competitor_landscape with queryClass and runId "latest"')
    expect(route('Which names answers give instead')).toContain('answers=not-mentioned')
    expect(route('Where answers get their sources')).toContain('canonry_analytics_sources with queryClass and runId "latest"')
    expect(route('What changed')).toContain('canonry_measurement_changes once per class')
    expect(route('What changed')).toContain('distribution')
    expect(route('Which metros')).toContain('weakestMarkets')
    expect(route('Which metros')).not.toContain('markets (every metro)')
    expect(route('Weakest or strongest Properties')).toContain('detailsOmitted')
    expect(route('Weakest or strongest Properties')).toContain('list=strongest-mentions')
    expect(route('Which metros')).toContain('list=markets')
    // The overview is read one class at a time, and a market through its own
    // scope, so a pooled or group figure never answers for a market.
    expect(route('Weakest or strongest Properties')).toContain('canonry_measurement_overview with queryClass "non-brand"')
    expect(route('Rates for one Property, group or market')).toContain('canonry_measurement_overview with queryClass "non-brand"')
    expect(route('Rates for one Property, group or market')).toContain('Branded is a separate call')
    expect(route('Rates for one Property, group or market')).toContain('never quote queryClass "all"')
    expect(route('Rates for one Property, group or market')).toContain('scope "market" with its marketKey')
    expect(route('Rates for one Property, group or market')).toContain('never quote a group figure under a market\'s name')
    // Sweep-over-sweep noise and partial results are hard rules, not hints.
    expect(prompt).toContain('a Property that moved 2 answers or fewer is within noise (withinNoise)')
    expect(prompt).toContain('never call those rows the biggest, all, or the full picture')
    // The runtime's own partial-list field counts as partial too.
    expect(prompt).toContain('__partialLists or __truncation is partial')
    expect(prompt).toContain('This line settles the project type')
    expect(prompt).not.toContain('—')
  })

  it('pins only real read tools, and leaves room for a loaded toolkit under the provider tool limit', () => {
    const now = new Date().toISOString()
    db.insert(measurementPlanVersions).values({
      id: 'v1', projectId: 'proj_acme', revision: 1, canonicalJson: JSON.stringify({ schemaVersion: 2, targets: [], groups: [] }), checksum: 'c', schemaVersion: 2, createdAt: now,
    }).run()
    db.insert(measurementPlans).values({ projectId: 'proj_acme', activeVersionId: 'v1', createdAt: now, updatedAt: now }).run()
    const { pinned } = aeroProjectShape(db, 'proj_acme')

    const byName = new Map(canonryMcpTools.map(tool => [tool.name as string, tool]))
    // A viewer turn only carries read tools, so a pinned write tool would vanish for it.
    for (const name of pinned) expect(byName.get(name)?.access, name).toBe('read')
    // The view reader and two toolkit controls accompany the skill readers.
    const aeroOnlyTools = buildSkillDocTools().length + 3
    // External MCP also offers tools that built-in Aero cannot load.
    const available = buildAeroStateTools({ client: {} as ApiClient, projectName: 'acme' }).map(tool => tool.name)
    const always = new Set([...pinned, ...available.filter(name => byName.get(name)?.tier === 'core')])
    for (const name of pinned) expect(available, name).toContain(name)
    for (const tier of new Set(canonryMcpTools.map(tool => tool.tier))) {
      const visible = new Set([...always, ...available.filter(name => byName.get(name)?.tier === tier)])
      expect(visible.size + aeroOnlyTools, tier).toBeLessThanOrEqual(MAX_VISIBLE_TOOLS)
    }
  })

  it('describes a legacy schema-v1 plan without inventing query classes, and names only tools that read it', () => {
    const now = new Date().toISOString()
    // v1 plans carry targets and groups but no classified assignments.
    const plan = { schemaVersion: 1, targets: [{ stableKey: 'harbor' }, { stableKey: 'bayside' }], groups: [{ stableKey: 'metro' }], usageEdges: [{ kind: 'target' }] }
    db.insert(measurementPlanVersions).values({
      id: 'v3', projectId: 'proj_acme', revision: 3, canonicalJson: JSON.stringify(plan), checksum: 'c', schemaVersion: 1, createdAt: now,
    }).run()
    db.insert(measurementPlans).values({ projectId: 'proj_acme', activeVersionId: 'v3', createdAt: now, updatedAt: now }).run()

    const shape = aeroProjectShape(db, 'proj_acme')
    expect(shape.prompt).toContain('legacy schema v1 (plan revision 3) with 2 Properties in 1 groups')
    expect(shape.prompt).toContain('not classified as branded or non-brand')
    expect(shape.prompt).not.toMatch(/\d+ branded and \d+ non-brand queries/)
    expect(shape.pinned).toEqual(['canonry_measurement_overview', 'canonry_measurement_plan_get', 'canonry_run_completeness'])
    expect(shape.pinned).not.toContain('canonry_measurement_portfolio_summary')
    // v1 plan runs carry a manifest, so completeness is read from their slots.
    expect(shape.prompt).toContain('measurement.displayedRunId to canonry_run_completeness')
    for (const tool of shape.pinned) expect(shape.prompt).toContain(tool)
  })

  it('never blocks a turn when the project cannot be read', () => {
    const broken = { select: () => { throw new Error('database is locked') } } as unknown as DatabaseClient
    expect(aeroProjectShape(broken, 'proj_acme')).toEqual({ prompt: '', pinned: [] })
  })
})
