import { expect, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { ComponentProps } from 'react'
import type {
  DraftMutationResponse, MeasurementDraftAuthoring, MeasurementDraftCompileCheck, MeasurementDraftDiffPreviewResponse, MeasurementDraftWarning, MeasurementPlanV2,
} from '@canonry/canonry-contracts'

import { ApiError } from '../src/api.js'
import { AdvancedMeasurementSection } from '../src/components/project/advanced-measurement/AdvancedMeasurementSection.js'
import type { AdvancedMeasurementService, GroupMembershipPreview, MeasurementAudienceAssignmentInput } from '../src/components/project/advanced-measurement/service.js'
import { NOW, QUERIES, draftFixture, property, type Draft, type DraftTarget } from './advanced-measurement-draft-fixture.js'

export { QUERIES, draftFixture, expectNoInternalWords, group, property } from './advanced-measurement-draft-fixture.js'

export const PROJECT = 'synthetic-portfolio'

/** The checksum of a saved version of the draft under the project's settings, so a test can tell which one was published. */
export function checksumOf(version: number, settings = 0): string {
  return [settings, version].map(value => String(value).padStart(32, '0')).join('')
}

interface FakeServiceOptions {
  initialDraft?: Draft
  /** The published revision, where it is not the one the draft was made from. */
  activeRevision?: number
  /** Folders of the project's sitemap by path, with the pages that importing one adds. */
  folders?: Record<string, DraftTarget[]>
  importWarnings?: MeasurementDraftWarning[]
  /** What the server finds wrong with the draft as it is now. */
  checks?: (authoring: MeasurementDraftAuthoring) => MeasurementDraftCompileCheck[]
  groupMembershipPreview?: Omit<GroupMembershipPreview, 'draftEtag'>
}

const NO_COUNTS = { targets: 0, includedTargets: 0, assignments: 0, unclassifiedAssignments: 0, groups: 0, competitors: 0 }

/** The setup's server in memory. A write is refused unless it names the version it was made from. */
export function createFakeService({
  initialDraft, activeRevision, folders = { '/properties/{slug}': [property(1, 'proposed')] }, importWarnings = [], checks = () => [], groupMembershipPreview,
}: FakeServiceOptions = {}) {
  let draft = initialDraft ? structuredClone(initialDraft) : null
  let revision = activeRevision ?? initialDraft?.baseActiveRevision ?? null
  let version = draft ? 7 : 0
  let settings = 0
  const etag = () => `"mpd_${version}"`

  function current(ifMatch: string): MeasurementDraftAuthoring {
    if (!draft) throw new ApiError('Measurement plan draft was not found.', 404)
    if (ifMatch !== etag()) throw new ApiError('The draft changed.', 412)
    return draft.authoring
  }
  function saved(warnings: MeasurementDraftWarning[] = []): DraftMutationResponse {
    version += 1
    return { etag: etag(), changed: true, warnings, counts: NO_COUNTS }
  }
  /** Every assignment, group membership and status of the Properties that are left out goes at once. */
  function leaveOut(authoring: MeasurementDraftAuthoring, isLeftOut: (targetKey: string) => boolean) {
    authoring.targets = authoring.targets.map(target => isLeftOut(target.stableKey) ? { ...target, status: 'excluded' } : target)
    authoring.assignments = authoring.assignments.filter(assignment => !isLeftOut(assignment.targetKey))
    authoring.groups = authoring.groups.map(item => ({ ...item, targetKeys: item.targetKeys.filter(key => !isLeftOut(key)) }))
  }
  function covered(authoring: MeasurementDraftAuthoring, { targetKeys, groupKeys }: MeasurementAudienceAssignmentInput): string[] {
    return targetKeys ?? [...new Set(authoring.groups.filter(item => groupKeys?.includes(item.stableKey)).flatMap(item => item.targetKeys))]
  }
  function pairs({ queryIds }: MeasurementAudienceAssignmentInput, targetKeys: readonly string[]) {
    return targetKeys.flatMap(targetKey => queryIds.map(queryId => ({ targetKey, queryId })))
  }
  function assign(authoring: MeasurementDraftAuthoring, added: readonly { targetKey: string; queryId: string }[]) {
    for (const { targetKey, queryId } of added) {
      if (authoring.assignments.some(item => item.targetKey === targetKey && item.queryId === queryId)) continue
      authoring.assignments.push({ targetKey, queryId, queryClass: 'non-brand', classificationSource: 'rule' })
    }
  }
  function plan(authoring: MeasurementDraftAuthoring): MeasurementPlanV2 {
    return {
      schemaVersion: 2,
      identities: { projectBrand: { canonicalHost: 'portfolio.example', ownedHosts: ['portfolio.example'], names: ['Example Portfolio'] } },
      targets: [], groups: [], querySnapshots: [], assignments: [], usageEdges: [],
      executionNodes: [...new Set(authoring.assignments.map(item => item.queryId))].map(queryId => ({
        stableKey: `execution-${queryId}`, queryId, queryText: queryId, context: { providers: ['gemini'], models: {}, location: null }, expectedSnapshots: 1,
      })),
      compiledChecksum: checksumOf(version, settings),
    }
  }

  const service: AdvancedMeasurementService = {
    loadSetup: vi.fn(async () => ({
      state: draft ? 'setup_in_progress' : 'simple',
      nextAction: draft ? 'continue_setup' : 'start_setup',
      mode: revision !== null ? 'active-v2' : draft ? 'draft-only' : 'simple',
      answerVisibilityProviderReady: true,
      activeRevision: revision,
      activeSchemaVersion: revision === null ? null : 2,
      draft: draft && { etag: etag(), updatedAt: NOW },
    }) as const),
    loadDraft: vi.fn(async () => structuredClone({ draft, etag: draft && etag() })),
    createDraft: vi.fn(async (_project, expectedActiveRevision) => {
      draft = draftFixture({ baseActiveRevision: expectedActiveRevision })
      return saved()
    }),
    sitemapFolders: vi.fn(async () => Object.entries(folders).map(([pathTemplate, pages]) => ({
      host: 'portfolio.example', pathTemplate, pages: pages.length, exampleUrl: pages[0]!.discoveredUrl!,
    }))),
    importSitemap: vi.fn(async (_project, ifMatch, { rule }) => {
      const { targets } = current(ifMatch)
      const known = new Set(targets.map(target => target.stableKey))
      targets.push(...structuredClone(folders[rule.primary.pathTemplate] ?? []).filter(page => !known.has(page.stableKey)))
      return saved(importWarnings)
    }),
    applySitemapSelection: vi.fn(async (_project, ifMatch, selections, selectedTargetKeys) => {
      const authoring = current(ifMatch)
      for (const { discoveryIdentity, action, targetKey } of selections) {
        const page = authoring.targets.find(target => target.status === 'proposed' && target.discoveryIdentity === discoveryIdentity)!
        if (action !== 'rebind') page.status = action === 'create' ? 'included' : 'excluded'
        else {
          const existing = authoring.targets.find(target => target.stableKey === targetKey && target.status !== 'proposed')
          if (!existing) throw new ApiError('Measurement Target was not found.', 404)
          existing.discoveredUrl = page.discoveredUrl
          existing.discoveryIdentity = page.discoveryIdentity
          existing.urlMatchers.push(...page.urlMatchers)
          authoring.targets.splice(authoring.targets.indexOf(page), 1)
        }
      }
      if (selectedTargetKeys) {
        for (const target of authoring.targets) if (selectedTargetKeys.includes(target.stableKey)) target.status = 'included'
        leaveOut(authoring, key => !selectedTargetKeys.includes(key))
      }
      return saved()
    }),
    excludeTarget: vi.fn(async (_project, ifMatch, targetKey) => {
      leaveOut(current(ifMatch), key => key === targetKey)
      return saved()
    }),
    upsertTarget: vi.fn(async (_project, ifMatch, target) => {
      const { targets } = current(ifMatch)
      const index = targets.findIndex(item => item.stableKey === target.stableKey)
      targets.splice(index === -1 ? targets.length : index, 1, structuredClone(target))
      return saved()
    }),
    confirmTargetNames: vi.fn(async (_project, ifMatch, targetKeys) => {
      for (const target of current(ifMatch).targets) if (targetKeys.includes(target.stableKey)) target.aliases.push(target.label)
      return saved()
    }),
    upsertGroup: vi.fn(async (_project, ifMatch, { competitors, ...next }) => {
      const { groups } = current(ifMatch)
      const index = groups.findIndex(item => item.stableKey === next.stableKey)
      groups.splice(index === -1 ? groups.length : index, 1, { ...next, competitors: competitors ?? groups[index]?.competitors ?? [] })
      return saved()
    }),
    removeGroup: vi.fn(async (_project, ifMatch, groupKey) => {
      const authoring = current(ifMatch)
      authoring.groups = authoring.groups.filter(item => item.stableKey !== groupKey)
      return saved()
    }),
    upsertCompetitor: vi.fn(async (_project, ifMatch) => { current(ifMatch); return saved() }),
    removeCompetitor: vi.fn(async (_project, ifMatch) => { current(ifMatch); return saved() }),
    previewGroupMembership: vi.fn(async () => ({ ...groupMembershipPreview!, draftEtag: etag() })),
    applyGroupMembership: vi.fn(async (_project, ifMatch, { acceptedRows }) => {
      current(ifMatch)
      return { ...saved(), appliedRows: acceptedRows.length, addedMemberships: acceptedRows.length, unchangedMemberships: 0 }
    }),
    previewAssignments: vi.fn(async (_project, input) => {
      const { assignments } = current(etag())
      const resolvedTargetKeys = covered(draft!.authoring, input)
      const requested = resolvedTargetKeys.length * input.queryIds.length
      const alreadyPresent = assignments.filter(item => resolvedTargetKeys.includes(item.targetKey) && input.queryIds.includes(item.queryId)).length
      const added = requested - alreadyPresent
      const fullRun = assignments.length + added
      return {
        draftEtag: etag(), groups: [], resolvedTargetKeys, overlapCount: 0,
        assignments: { requested, added, alreadyPresent },
        execution: { addedNodes: added, addedProviderCalls: added, fullRunNodes: fullRun, fullRunProviderCalls: fullRun },
      }
    }),
    applyAssignments: vi.fn(async (_project, ifMatch, input) => {
      const authoring = current(ifMatch)
      assign(authoring, pairs(input, covered(authoring, input)))
      return saved()
    }),
    replaceAssignments: vi.fn(async (_project, ifMatch, input) => {
      const authoring = current(ifMatch)
      const kept = covered(authoring, input)
      authoring.assignments = authoring.assignments.filter(item => !input.queryIds.includes(item.queryId) || kept.includes(item.targetKey))
      assign(authoring, pairs(input, kept))
      return saved()
    }),
    applyPairedAssignments: vi.fn(async (_project, ifMatch, added) => {
      assign(current(ifMatch), added)
      return saved()
    }),
    removeAssignment: vi.fn(async (_project, ifMatch, targetKeys, queryId) => {
      const authoring = current(ifMatch)
      authoring.assignments = authoring.assignments.filter(item => item.queryId !== queryId || !targetKeys.includes(item.targetKey))
      return saved()
    }),
    previewMarketRouting: vi.fn(async (_project, { marketKeys }) => {
      const { assignments, reportingScopes = [] } = current(etag())
      const matchedEdges = reportingScopes.filter(market => marketKeys.includes(market.stableKey)).flatMap(market => market.usageEdges).length
      return {
        draftEtag: etag(), markets: [], matchedEdges, changedEdges: matchedEdges,
        execution: { addedNodes: matchedEdges, addedProviderCalls: matchedEdges, fullRunNodes: assignments.length, fullRunProviderCalls: assignments.length + matchedEdges },
      }
    }),
    routeMarkets: vi.fn(async (_project, ifMatch) => { current(ifMatch); return saved() }),
    upsertMarket: vi.fn(async (_project, ifMatch, market) => {
      const authoring = current(ifMatch)
      authoring.reportingScopes = [...(authoring.reportingScopes ?? []).filter(scope => scope.stableKey !== market.stableKey), structuredClone(market)]
      return saved()
    }),
    diffPreview: vi.fn(async (): Promise<MeasurementDraftDiffPreviewResponse> => {
      const authoring = current(etag())
      const found = checks(authoring)
      if (found.some(check => check.severity === 'fail')) return { ok: false, compiledChecksum: null, checks: found, diff: null }
      const same = { added: [], removed: [], changed: [], unchanged: [] }
      return {
        ok: true, compiledChecksum: checksumOf(version, settings), checks: found, counts: NO_COUNTS, plan: plan(authoring),
        diff: {
          activeRevision: revision,
          targets: { ...same, added: authoring.targets.map(target => target.stableKey) },
          groups: same,
          assignments: { added: authoring.assignments.length, removed: 0, reclassified: 0 },
          execution: { addedNodeKeys: [], removedNodeKeys: [] },
        },
      }
    }),
    publish: vi.fn(async (_project, ifMatch, { expectedActiveRevision, expectedCompiledChecksum }) => {
      const published = plan(current(ifMatch))
      if (expectedActiveRevision !== revision) throw new ApiError('The published setup changed.', 409)
      if (expectedCompiledChecksum !== published.compiledChecksum) throw new ApiError('The compiled plan changed after it was reviewed.', 409)
      revision = (revision ?? 0) + 1
      draft = null
      return { published: true, active: { revision, checksum: expectedCompiledChecksum, compiledChecksum: expectedCompiledChecksum, createdAt: NOW, plan: published } }
    }),
    discard: vi.fn(async (_project, ifMatch) => {
      current(ifMatch)
      draft = null
      return { discarded: true }
    }),
  }

  return {
    service,
    /** The saved draft as the server has it now. */
    authoring: () => structuredClone(draft!.authoring),
    /** Someone else saves the draft, so the version this browser holds is no longer the latest. */
    changeElsewhere(change: (authoring: MeasurementDraftAuthoring) => void = () => {}) {
      change(draft!.authoring)
      version += 1
    },
    /** Someone else publishes. With `rebase` the server moves the draft on to the new revision too. */
    publishElsewhere({ rebase = false } = {}) {
      revision = (revision ?? 0) + 1
      if (!rebase) return
      draft!.baseActiveRevision = revision
      version += 1
    },
    discardElsewhere() { draft = null },
    /** Someone changes the project's settings. The draft stays as it is, and compiles to another plan. */
    changeSettings() { settings += 1 },
  }
}

export type FakeService = ReturnType<typeof createFakeService>

export function renderSection(fake: FakeService, overrides: Partial<ComponentProps<typeof AdvancedMeasurementSection>> = {}) {
  const props = { projectName: PROJECT, queries: QUERIES, isQueryLoading: false, isQueryError: false, service: fake.service, ...overrides }
  const view = render(<AdvancedMeasurementSection {...props} />)
  return {
    ...view,
    update: (next: Partial<ComponentProps<typeof AdvancedMeasurementSection>>) => view.rerender(<AdvancedMeasurementSection {...props} {...next} />),
  }
}

export type StepName = 'Import' | 'Properties' | 'Queries' | 'Review'

export async function stepButton(name: StepName): Promise<HTMLElement> {
  const steps = await screen.findByRole('navigation', { name: 'Setup steps' })
  return within(steps).getByRole('button', { name: new RegExp(`^${name}`) })
}

/** Goes to a step through the step line, which is closed while a change is being saved. */
export async function openStep(name: StepName): Promise<void> {
  const button = await stepButton(name)
  await waitFor(() => expect(button).toHaveProperty('disabled', false))
  fireEvent.click(button)
  expect(button.getAttribute('aria-current')).toBe('step')
}

export async function clickReady(name: string | RegExp): Promise<void> {
  await waitFor(() => expect(screen.getByRole('button', { name })).toHaveProperty('disabled', false))
  fireEvent.click(screen.getByRole('button', { name }))
}

export function choose(label: string, option: string | RegExp): void {
  const select = screen.getByRole('combobox', { name: label })
  fireEvent.change(select, { target: { value: within(select).getByRole<HTMLOptionElement>('option', { name: option }).value } })
}

export function type(label: string, value: string): void {
  fireEvent.change(screen.getByLabelText(label), { target: { value } })
}

export function tick(...names: string[]): void {
  for (const name of names) fireEvent.click(screen.getByRole('checkbox', { name }))
}

/** The setup waits a moment for more changes before it asks the server what a choice adds. */
export async function settle(change: () => void): Promise<void> {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    change()
    await act(async () => { await vi.advanceTimersByTimeAsync(300) })
  } finally {
    vi.useRealTimers()
  }
}
