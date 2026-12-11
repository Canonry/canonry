import {
  AppError,
  mapWithConcurrency,
  RunStatuses,
  webflowSeoUrlKey,
  type WebflowInventoryDto,
  type WebflowInventoryQuery,
  type WebflowInventoryUrlRow,
  type WebflowPublicHtmlDto,
  type WebflowSeoProjectSignalsDto,
  type WebflowSeoSignalsDto,
  type WebflowSnapshotDto,
  type WebflowSyncDto,
} from '@canonry/canonry-contracts'
import { WebflowApiError } from '@canonry/canonry-integration-webflow'
import { type WebflowSnapshotClaim, type WebflowSnapshotRepository, type WebflowSnapshotRunRow } from '@canonry/canonry-db'
import { containsCredential, snapshotObservation, snapshotSignals, snapshotUrl } from './webflow-snapshot-evidence.js'

const ROWS_PER_REQUEST = 12
const MAX_OBSERVATIONS_PER_SYNC = 2500
const DEFAULT_RETRY_MS = 60_000

type Signals = Record<string, WebflowSeoSignalsDto>
type PublicRead = (url: string) => Promise<WebflowPublicHtmlDto>

function isPublicRow(row: WebflowInventoryDto['rows'][number]): row is WebflowInventoryUrlRow {
  return 'kind' in row
}

export function webflowSnapshotDto(row: WebflowSnapshotRunRow): WebflowSnapshotDto {
  return {
    id: row.id, projectId: row.projectId, siteId: row.siteId, localeId: row.localeId, host: row.resolvedHost ?? row.host,
    status: row.status, full: row.full, catalogComplete: row.catalogComplete,
    analysisCoverage: row.analysisSourceChanged ? 'partial' : 'pinned',
    analysisWarning: row.analysisSourceChanged ? 'storedSourcesChanged' : null, startedAt: row.startedAt,
    finishedAt: row.finishedAt, sourceRevision: row.sourceRevision, total: row.total, seen: row.seen, failure: row.failure,
  }
}

function result(row: WebflowSnapshotRunRow): WebflowSyncDto {
  return { snapshot: webflowSnapshotDto(row), resume: row.status === RunStatuses.running ? row.resumeKey : null, retryAt: row.retryAt }
}

interface CollectWebflowSnapshotInput {
  repo: WebflowSnapshotRepository
  claim: WebflowSnapshotClaim
  token: string
  inventory: (query: WebflowInventoryQuery) => Promise<WebflowInventoryDto>
  publicRead: PublicRead
  captureAnalysis: (urls: string[], capturedAt: string, expectedRevision: string | null, includeProject: boolean) => {
    signals: Signals
    projectSignals?: WebflowSeoProjectSignalsDto | null
    sourceChanged: boolean
  }
  assertCurrentConnection: () => void
}

function now() {
  return new Date().toISOString()
}

function retryTime(delayMs: number | null | undefined) {
  const usable = delayMs !== undefined && delayMs !== null && Number.isFinite(delayMs) ? delayMs : DEFAULT_RETRY_MS
  return new Date(Date.now() + Math.min(Math.max(0, usable), 24 * 60 * 60_000)).toISOString()
}

export async function collectWebflowSnapshot(input: CollectWebflowSnapshotInput): Promise<WebflowSyncDto> {
  try {
    return await collectBatch(input)
  } catch (error) {
    // An inventory failure may already have checkpointed. Release only a lease this request still owns.
    input.repo.releaseInterrupted(input.claim, now())
    throw error
  }
}

async function collectBatch(input: CollectWebflowSnapshotInput): Promise<WebflowSyncDto> {
  const { claim, repo, token } = input
  const { run } = claim
  const pause = (failure: 'interrupted' | 'provider_rate_limited', retryAt?: string) => result(repo.checkpoint(claim, {
    sourceRevision: run.sourceRevision, total: run.total, nextCursor: run.nextCursor,
    catalogComplete: run.catalogComplete, observations: [], failure, retryAt, now: now(),
  }))
  const failChangedSource = () => result(repo.checkpoint(claim, {
    sourceRevision: run.sourceRevision, total: run.total, nextCursor: null,
    catalogComplete: false, observations: [], failure: 'source_changed', now: now(),
  }))

  let inventory: WebflowInventoryDto
  try {
    inventory = await input.inventory({
      section: 'urls', localeId: run.localeId ?? undefined, host: run.host ?? undefined,
      cursor: run.nextCursor ?? undefined, limit: ROWS_PER_REQUEST,
    })
  } catch (error) {
    input.assertCurrentConnection()
    if (error instanceof WebflowApiError && error.kind === 'rate_limited') {
      return pause('provider_rate_limited', retryTime(error.retryAfterMs))
    }
    if (run.nextCursor !== null && error instanceof Error && error.message.startsWith('Webflow cursor is invalid')) {
      return failChangedSource()
    }
    if (error instanceof AppError || (error instanceof WebflowApiError && (error.kind === 'auth' || error.kind === 'scope'))) {
      repo.checkpoint(claim, {
        observations: [], sourceRevision: run.sourceRevision, total: run.total, nextCursor: null,
        catalogComplete: false, failure: 'inventory_partial', now: now(),
      })
      throw error
    }
    return pause('interrupted')
  }

  const { revision, total } = inventory
  input.assertCurrentConnection()
  if (run.sourceRevision !== null && run.sourceRevision !== revision) return failChangedSource()
  const catalogComplete = inventory.coverage === 'complete' && inventory.host !== null && (!inventory.truncated || inventory.nextCursor !== null)
  const rows = inventory.rows.filter(isPublicRow)
  const alreadySeen = repo.seenIdentities(claim, rows.map(row => row.identity))
  const pending = rows.filter(row => !alreadySeen.has(row.identity)
    && row.url === snapshotUrl(row.url) && !containsCredential(row.url, token))
  const constrained = pending.slice(0, Math.max(0, MAX_OBSERVATIONS_PER_SYNC - run.seen))
  const atBudget = run.seen + constrained.length >= MAX_OBSERVATIONS_PER_SYNC && inventory.nextCursor !== null
    || constrained.length < pending.length

  const observations = await mapWithConcurrency(constrained, 2, async row => {
    const evidence = await input.publicRead(row.url)
    return { row, evidence }
  }).catch(() => null)
  input.assertCurrentConnection()
  if (observations === null) return pause('interrupted')
  const throttled = observations.filter(({ evidence }) => evidence.transport.status === 429)
  const busy = observations.some(({ evidence }) => evidence.transport.state === 'busy')
  const received = observations.filter(({ evidence }) => evidence.transport.status !== 429 && evidence.transport.state !== 'busy')
  const analysis = run.analysisSourceChanged ? { signals: {} as Signals, sourceChanged: true }
    : input.captureAnalysis(received.map(({ row }) => row.url), run.startedAt, run.analysisRevision, run.sourceRevision === null)
  const saved = received.map(({ row, evidence }) => snapshotObservation(row, evidence, token, revision,
    analysis.signals[webflowSeoUrlKey(row.url) ?? ''] ?? null))
  const projectSignals = analysis.projectSignals === undefined ? undefined : snapshotSignals(analysis.projectSignals, token)
  const failure = throttled.length ? 'provider_rate_limited' : busy ? 'interrupted'
    : atBudget ? 'storage_limit' : inventory.nextCursor === null && !catalogComplete ? 'inventory_partial' : undefined
  const nextCursor = throttled.length || busy ? run.nextCursor : atBudget ? null : inventory.nextCursor

  return result(repo.checkpoint(claim, {
    sourceRevision: revision, nextCursor, total, catalogComplete, observations: saved,
    projectSignals, analysisSourceChanged: analysis.sourceChanged, failure, host: inventory.host,
    retryAt: throttled.length ? retryTime(Math.max(...throttled.map(({ evidence }) => evidence.transport.retryAfterMs ?? DEFAULT_RETRY_MS))) : null,
    now: now(),
  }))
}
