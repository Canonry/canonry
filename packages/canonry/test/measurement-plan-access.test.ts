import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { maxOperationAccess, type OperationAccess } from '@canonry/canonry-contracts'
import {
  ADVANCED_MEASUREMENT_OPERATIONS,
  ADVANCED_MEASUREMENT_OPERATION_ACCESS,
  type AdvancedMeasurementOperation,
} from '../src/commands/measurement-plan.js'
import { ApiClient, classifyStoredOnlyRequest } from '../src/client.js'
import { REGISTERED_CLI_COMMANDS } from '../src/cli-commands.js'

// `measurement-plan advanced` runs many operations under one command, so its
// access is resolved per call. Each operation's declared access must be the
// most any client call it makes does, by the API's classification of the
// route that call sends. The lists mirror runAdvancedMeasurementOperation and,
// for draft-action, runMeasurementDraftAction; a source check below keeps
// them complete.
const CLIENT_CALLS: Readonly<Record<AdvancedMeasurementOperation, readonly string[]>> = {
  'visibility': ['getVisibilityReport'],
  'query-workspace': ['getQueryTrackingWorkspace'],
  'query-preview': ['previewQueryTracking'],
  'query-commit': ['commitQueryTracking'],
  'setup': ['getMeasurementSetup'],
  'overview': ['getMeasurementOverview'],
  'portfolio-summary': ['getMeasurementPortfolioSummary'],
  'property-questions': ['getMeasurementPropertyQuestions'],
  'question-result': ['getMeasurementQuestionResult'],
  'property-competitors': ['getMeasurementPropertyCompetitors'],
  'changes': ['getMeasurementChanges'],
  'data-quality': ['getMeasurementDataQuality'],
  'draft': ['getMeasurementPlanDraft'],
  'draft-targets': ['getMeasurementDraftTargets'],
  'draft-assignments': ['getMeasurementDraftAssignments'],
  'draft-groups': ['getMeasurementDraftGroups'],
  'draft-action': [
    'applyMeasurementDraftAssignments',
    'applyMeasurementDraftGroupMembership',
    'applyMeasurementDraftSitemapSelection',
    'applyPairedMeasurementDraftAssignments',
    'classifyMeasurementDraftAssignments',
    'clearMeasurementDraftAssignments',
    'compileMeasurementDraftPreview',
    'createMeasurementPlanDraft',
    'diffMeasurementDraftPreview',
    'discardMeasurementDraft',
    'excludeMeasurementDraftTarget',
    'importMeasurementDraftSitemap',
    'mergeMeasurementDraftTargets',
    'previewMeasurementDraftAssignments',
    'previewMeasurementDraftGroupMembership',
    'previewMeasurementDraftMarketRouting',
    'publishMeasurementDraft',
    'rebindMeasurementDraftTarget',
    'removeMeasurementDraftAssignment',
    'removeMeasurementDraftCompetitor',
    'removeMeasurementDraftGroup',
    'renameMeasurementDraftTarget',
    'replaceMeasurementDraftAssignments',
    'routeMeasurementDraftMarkets',
    'upsertMeasurementDraftCompetitor',
    'upsertMeasurementDraftGroup',
    'upsertMeasurementDraftMarket',
    'upsertMeasurementDraftTarget',
  ],
  'deactivate': ['deactivateMeasurementPlan'],
  'query-sets': ['listMeasurementQuerySets'],
  'query-set-get': ['getMeasurementQuerySet'],
  'query-set-upsert': ['upsertMeasurementQuerySet'],
  'query-set-delete': ['deleteMeasurementQuerySet'],
  'query-templates': ['listMeasurementQueryTemplates'],
  'query-template-upsert': ['upsertMeasurementQueryTemplate'],
  'query-template-delete': ['deleteMeasurementQueryTemplate'],
  'query-template-apply': ['applyMeasurementQueryTemplate'],
}

const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src')

/** The `client.<method>(` names called inside one exported function's body. */
function clientCallsIn(file: string, functionName: string): string[] {
  const source = fs.readFileSync(path.join(SRC, file), 'utf-8')
  const start = source.search(new RegExp(`export (async )?function ${functionName}\\(`))
  expect(start, `${functionName} in ${file}`).toBeGreaterThanOrEqual(0)
  const end = source.indexOf('\n}\n', start)
  return [...source.slice(start, end).matchAll(/client\.([A-Za-z]+)\(/g)].map(match => match[1]!)
}

/** The route each client method sends, classified the way the client and server classify it. */
async function accessOfClientCall(client: ApiClient, sent: Array<{ method: string; url: string }>, method: string): Promise<OperationAccess> {
  sent.length = 0
  const call = (client as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>)[method]
  expect(call, method).toBeTypeOf('function')
  // Path parameters, bodies and queries only need to reach the wire: the
  // route is what is classified, and the stub's reply need not parse.
  const args = Array.from({ length: Math.max(0, call!.length - 1) }, () => 'x')
  await call!.call(client, 'acme', ...args).catch(() => undefined)
  expect(sent.length, `${method} sends a request`).toBeGreaterThan(0)
  return maxOperationAccess(sent.map(request => classifyStoredOnlyRequest(request.method, request.url).access))
}

describe('measurement-plan advanced access per operation', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('lists every client call the Advanced operations make', () => {
    const listed = new Set(Object.values(CLIENT_CALLS).flat())
    const called = new Set([
      ...clientCallsIn('commands/measurement-plan.ts', 'runAdvancedMeasurementOperation'),
      ...clientCallsIn('measurement-draft-actions.ts', 'runMeasurementDraftAction'),
    ])
    expect([...called].sort()).toEqual([...listed].sort())
    expect(Object.keys(CLIENT_CALLS).sort()).toEqual([...ADVANCED_MEASUREMENT_OPERATIONS].sort())
  })

  it('declares each operation as the most its calls do, by the routes they send', async () => {
    const sent: Array<{ method: string; url: string }> = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = input instanceof Request ? input : new Request(String(input), init)
      sent.push({ method: request.method, url: request.url })
      return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
    })
    const client = new ApiClient('http://127.0.0.1:9', 'test-key', { skipProbe: true })

    const derived: Record<string, OperationAccess> = {}
    for (const operation of ADVANCED_MEASUREMENT_OPERATIONS) {
      const accesses: OperationAccess[] = []
      for (const method of CLIENT_CALLS[operation]) accesses.push(await accessOfClientCall(client, sent, method))
      derived[operation] = maxOperationAccess(accesses)
    }
    expect(derived).toEqual(ADVANCED_MEASUREMENT_OPERATION_ACCESS)
  })

  it('resolves the command access from the operation, and holds an unknown one to write', () => {
    const spec = REGISTERED_CLI_COMMANDS.find(command => command.path.join(' ') === 'measurement-plan advanced')!
    const accessOf = (operation?: string) => spec.accessFor?.({ positionals: ['acme', ...(operation ? [operation] : [])], values: {}, dryRun: false })
    expect(spec.access).toBe('write')
    expect(accessOf('overview')).toBe('stored')
    expect(accessOf('property-questions')).toBe('stored')
    expect(accessOf('query-commit')).toBe('write')
    expect(accessOf('draft-action')).toBe('write')
    expect(accessOf('nope')).toBe('write')
    expect(accessOf()).toBe('write')
  })
})
