import {
  notFound,
  operationInProgress,
  RunStatuses,
  shellQuote,
  validationError,
  webflowSeoUrlKey,
  type WebflowChangesDto,
  type WebflowChangesQuery,
  type WebflowSeoContextDto,
  type WebflowSeoContextQuery,
  type WebflowSnapshotObservationDto,
} from '@canonry/canonry-contracts'
import type { WebflowSnapshotRepository, WebflowSnapshotRunRow, WebflowSnapshotScope } from '@canonry/canonry-db'
import { webflowWindow } from './webflow-evidence.js'
import { filterWebflowSeoProjectSignals, filterWebflowSeoSignals, findWebflowExactBodyDuplicates } from './webflow-seo-signals.js'
import { diffWebflowSnapshots } from './webflow-snapshot-changes.js'
import { webflowSnapshotDto } from './webflow-sync.js'

function decodeCursor(cursor: string | undefined, snapshot?: string): { snapshot?: string; window?: string } {
  if (cursor === undefined) return { snapshot }
  try {
    const parsed: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString())
    if (!Array.isArray(parsed) || parsed.length !== 2 || typeof parsed[0] !== 'string' || typeof parsed[1] !== 'string'
      || (snapshot !== undefined && parsed[0] !== snapshot)) throw new Error()
    return { snapshot: parsed[0], window: parsed[1] }
  } catch {
    throw validationError('This Webflow cursor is invalid or belongs to a different snapshot.')
  }
}

function encodeCursor(snapshot: string, cursor: string | null): string | null {
  return cursor === null ? null : Buffer.from(JSON.stringify([snapshot, cursor])).toString('base64url')
}

function getSnapshot(repo: WebflowSnapshotRepository, scope: WebflowSnapshotScope, id?: string): WebflowSnapshotRunRow | undefined {
  if (id === undefined) return repo.latest(scope, RunStatuses.completed)
    ?? (scope.localeId === null ? undefined : repo.latest({ ...scope, localeId: null }, RunStatuses.completed))
  const snapshot = repo.get(scope, id)
  if (!snapshot) throw notFound('Webflow snapshot', id)
  if (snapshot.status === RunStatuses.running) throw operationInProgress('This Webflow snapshot is still collecting evidence.')
  return snapshot
}

function selectedEvidence(row: WebflowSnapshotObservationDto, query: WebflowSeoContextQuery): WebflowSnapshotObservationDto {
  const include = new Set(query.include ?? [])
  const evidence = row.publicEvidence
  const includePublic = include.has('content') || include.has('metadata') || include.has('links') || include.has('assets') || include.has('schema')
  const includeSignals = include.has('signals') || include.has('queries') || include.has('competitors') || include.has('links')
  return {
    ...row,
    publicEvidence: evidence && includePublic ? {
      transport: evidence.transport,
      metadata: include.has('metadata') ? evidence.metadata : [],
      headings: include.has('content') ? evidence.headings : [],
      content: include.has('content') ? evidence.content : [],
      links: include.has('links') ? evidence.links : [],
      images: include.has('assets') ? evidence.images : [],
      schema: include.has('schema') ? evidence.schema : [],
      findings: evidence.findings,
    } : null,
    signals: row.signals && includeSignals ? filterWebflowSeoSignals(row.signals, { from: query.from, to: query.to }) : null,
  }
}

function duplicateEvidence(rows: WebflowSnapshotObservationDto[]) {
  function content(row: WebflowSnapshotObservationDto, section: 'body' | 'title' | 'description'): string | null {
    const evidence = row.publicEvidence
    const status = evidence?.transport.status
    if (!evidence || evidence.transport.coverage !== 'complete' || status == null || status < 200 || status >= 300) return null
    if (section === 'body') {
      const body = evidence.content.map(excerpt => excerpt.text).join(' ')
      return body && !/\[(?:REDACTED|TRUNCATED)\]/.test(body) ? body : null
    }
    const values = [...new Set(evidence.metadata.flatMap(meta => meta.kind === section && meta.value ? [meta.value] : []))]
    return values.length === 1 && !/\[(?:REDACTED|TRUNCATED)\]/.test(values[0]!) ? values[0]! : null
  }
  const same = (section: 'body' | 'title' | 'description') => findWebflowExactBodyDuplicates(
    rows.map(row => ({ id: row.id, url: row.authoredUrl, bodyText: content(row, section) })),
  )
  return { title: same('title'), description: same('description'), body: same('body') }
}

function rowSelection(rows: WebflowSnapshotObservationDto[], query: WebflowSeoContextQuery) {
  const candidates = rows.filter(row => (query.localeId === undefined || row.localeId === query.localeId || row.cmsLocaleId === query.localeId)
    && (query.collection === undefined || row.collectionId === query.collection))
  if (query.url === undefined) return { rows: candidates, urlMatch: null }
  const key = webflowSeoUrlKey(query.url)
  if (!key) throw validationError('Use a public Webflow URL without credentials or signed parameters.')
  const exact = candidates.filter(row => [row.authoredUrl, row.resolvedUrl].some(value => webflowSeoUrlKey(value) === key))
  if (exact.length) return {
    rows: exact,
    urlMatch: { state: exact.length > 1 ? 'ambiguous' as const : 'exact' as const, identities: exact.map(row => row.identity) },
  }
  const canonicals = candidates.filter(row => webflowSeoUrlKey(row.canonical) === key)
  return {
    rows: [],
    urlMatch: {
      state: canonicals.length ? 'canonical-only' as const : 'missing' as const,
      identities: canonicals.map(row => row.identity),
    },
  }
}

export function readWebflowSeoContext(
  repo: WebflowSnapshotRepository, scope: WebflowSnapshotScope, projectName: string, query: WebflowSeoContextQuery,
): WebflowSeoContextDto {
  if (query.from && query.to && query.from > query.to) throw validationError('The start date must be on or before the end date.')
  const cursorSelection = decodeCursor(query.cursor, query.snapshot)
  const snapshot = getSnapshot(repo, scope, cursorSelection.snapshot)
  const attempt = repo.latest(scope) ?? (scope.localeId === null ? undefined : repo.latest({ ...scope, localeId: null }))
  const latestAttempt = attempt ? webflowSnapshotDto(attempt) : null
  const command = `canonry webflow sync ${shellQuote(projectName)}${query.localeId ? ' --locale ' + shellQuote(query.localeId) : ''}${query.host ? ' --host ' + shellQuote(query.host) : ''}`
  if (!snapshot) {
    if (query.cursor) throw validationError('This Webflow cursor has no matching snapshot.')
    return {
      snapshot: null, latestAttempt, missing: { reason: 'No completed Webflow snapshot covers the selection.', command },
      rows: [], urlMatch: null, projectSignals: null, total: 0, returned: 0, truncated: false, nextCursor: null, freshness: null,
    }
  }

  if (query.host !== undefined && (snapshot.resolvedHost ?? snapshot.host) !== query.host.toLowerCase()) {
    throw validationError('This Webflow snapshot does not cover the selected host.')
  }
  const { cursor: _cursor, snapshot: _snapshot, limit, ...selection } = query
  const observations = repo.observations(scope, snapshot.id)
  const matched = rowSelection(observations, query)
  const duplicates = query.url || query.include?.some(section => section === 'content' || section === 'metadata')
    ? duplicateEvidence(observations) : undefined
  const window = webflowWindow(matched.rows, ['seo-context', scope.projectId, scope.siteId, scope.connectionCreatedAt, snapshot.id, selection],
    snapshot.sourceRevision ?? snapshot.id, cursorSelection.window, limit)
  return {
    snapshot: webflowSnapshotDto(snapshot), latestAttempt, missing: null, urlMatch: matched.urlMatch,
    ...window, nextCursor: encodeCursor(snapshot.id, window.nextCursor), returned: window.rows.length, rows: window.rows.map(row => ({
      ...selectedEvidence(row, query),
      ...(duplicates ? { duplicates: {
        title: duplicates.title.get(row.id) ?? [],
        description: duplicates.description.get(row.id) ?? [],
        body: duplicates.body.get(row.id) ?? [],
      } } : {}),
    })),
    projectSignals: snapshot.projectSignals ? filterWebflowSeoProjectSignals(snapshot.projectSignals, { from: query.from, to: query.to }) : null,
    freshness: { startedAt: snapshot.startedAt, finishedAt: snapshot.finishedAt },
  }
}

export function readWebflowChanges(repo: WebflowSnapshotRepository, scope: WebflowSnapshotScope, query: WebflowChangesQuery): WebflowChangesDto {
  const before = getSnapshot(repo, scope, query.since)!
  const cursorSelection = decodeCursor(query.cursor, query.snapshot)
  const current = cursorSelection.snapshot ? getSnapshot(repo, scope, cursorSelection.snapshot)
    : repo.latest({ ...scope, localeId: before.localeId, host: before.resolvedHost ?? before.host }, RunStatuses.completed)
  if (!current) throw notFound('Comparable Webflow snapshot', query.since)
  if ((current.resolvedHost ?? current.host) !== (before.resolvedHost ?? before.host) || current.localeId !== before.localeId || current.startedAt < before.startedAt) {
    throw validationError('Compare snapshots in chronological order for the same host and locale.')
  }
  const removalsMeasured = before.status === RunStatuses.completed && current.status === RunStatuses.completed
    && current.full && before.catalogComplete && current.catalogComplete
  const changes = diffWebflowSnapshots(repo.observations(scope, before.id), repo.observations(scope, current.id), removalsMeasured)
  const window = webflowWindow(changes, ['changes', scope.projectId, scope.siteId, scope.connectionCreatedAt, before.id, current.id],
    current.sourceRevision ?? current.id, cursorSelection.window, query.limit)
  return { ...window, nextCursor: encodeCursor(current.id, window.nextCursor), returned: window.rows.length, removalsMeasured, since: webflowSnapshotDto(before), snapshot: webflowSnapshotDto(current) }
}
