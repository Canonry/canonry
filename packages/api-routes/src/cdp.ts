import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import type { FastifyInstance } from 'fastify'
import { eq, and } from 'drizzle-orm'
import { querySnapshots, runs, queries } from '@canonry/canonry-db'
import { cdpScreenshotRequestSchema, type CdpScreenshotRequest, type CdpScreenshotResultDto, type CdpStatusDto, CitationStates, conflict, isCitationStateMeasured, notFound, notImplemented, readCitationState, validationError, type GroundingSource } from '@canonry/canonry-contracts'
import { createSnapshotPlanAttributor } from './measurement-report-adapter.js'
import { resolveProject } from './helpers.js'
import { assertProjectScope, requireScope } from './auth.js'
import { SETTINGS_WRITE_SCOPE } from './settings.js'
import { connectionRoute, startConnectionAttempt } from './connection-telemetry.js'

export interface CDPRoutesOptions {
  /** Callback to get CDP connection status */
  getCdpStatus?: () => Promise<CdpStatusDto>
  /** The one-off query runs only after validating the full target list. */
  onCdpScreenshot?: (query: string, targets?: CdpScreenshotRequest['targets'], signal?: AbortSignal) => Promise<CdpScreenshotResultDto['results']>
  /** Callback to configure the CDP endpoint (host + port) */
  onCdpConfigure?: (host: string, port: number) => Promise<void> | void
  /** API route prefix (default: '/api/v1') */
  routePrefix?: string
}

function getScreenshotDir(): string {
  return path.join(os.homedir(), '.canonry', 'screenshots')
}

export async function cdpRoutes(app: FastifyInstance, opts: CDPRoutesOptions) {

  // GET /screenshots/:snapshotId — serve a screenshot PNG
  app.get<{ Params: { snapshotId: string } }>('/screenshots/:snapshotId', async (request, reply) => {
    const { snapshotId } = request.params

    const snapshot = app.db
      .select({ screenshotPath: querySnapshots.screenshotPath, projectId: runs.projectId })
      .from(querySnapshots)
      .innerJoin(runs, eq(querySnapshots.runId, runs.id))
      .where(eq(querySnapshots.id, snapshotId))
      .get()

    if (!snapshot?.screenshotPath) {
      const err = notFound('Screenshot', snapshotId)
      return reply.code(err.statusCode).send(err.toJSON())
    }
    // A project-scoped key may only read its own project's screenshots.
    assertProjectScope(request, snapshot.projectId)

    const base = path.resolve(getScreenshotDir())
    const fullPath = path.resolve(path.join(base, snapshot.screenshotPath))
    // Prevent path traversal: ensure resolved path stays within base dir
    if (!fullPath.startsWith(base + path.sep) && fullPath !== base) {
      const err = notFound('Screenshot', snapshotId)
      return reply.code(err.statusCode).send(err.toJSON())
    }
    if (!fs.existsSync(fullPath)) {
      const err = notFound('Screenshot file', snapshotId)
      return reply.code(err.statusCode).send(err.toJSON())
    }

    const stream = fs.createReadStream(fullPath)
    return reply.type('image/png').send(stream)
  })

  // PUT /settings/cdp — configure the CDP endpoint (host + port)
  app.put<{ Body: { host: string; port?: number } }>('/settings/cdp', connectionRoute(app, () => ({ integration: 'cdp', action: 'connect' }), async (request, reply, attempt) => {
    requireScope(request, SETTINGS_WRITE_SCOPE)
    if (!opts.onCdpConfigure) {
      const err = notImplemented('CDP configuration not supported in this deployment')
      attempt.failed(err)
      return reply.code(err.statusCode).send(err.toJSON())
    }
    const { host, port = 9222 } = request.body
    if (!host || typeof host !== 'string') {
      const err = validationError('host is required')
      attempt.failed(err)
      return reply.code(err.statusCode).send(err.toJSON())
    }
    // Restrict to loopback addresses only — arbitrary hosts would allow SSRF
    const ALLOWED_HOSTS = ['localhost', '127.0.0.1', '::1']
    if (!ALLOWED_HOSTS.includes(host)) {
      const err = validationError('host must be localhost, 127.0.0.1, or ::1')
      attempt.failed(err, 'BLOCKED_UNSAFE_URL')
      return reply.code(err.statusCode).send(err.toJSON())
    }
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      const err = validationError('port must be an integer between 1 and 65535')
      attempt.failed(err)
      return reply.code(err.statusCode).send(err.toJSON())
    }
    await opts.onCdpConfigure(host, port)
    return reply.code(200).send({ endpoint: `ws://${host}:${port}` })
  }))

  // GET /cdp/status — CDP connection health + tab status
  app.get('/cdp/status', async (_request, reply) => {
    if (!opts.getCdpStatus) {
      const err = notImplemented('CDP not configured')
      return reply.code(err.statusCode).send(err.toJSON())
    }
    // A status read is a connection test only once an endpoint is configured.
    const attempt = startConnectionAttempt(app, { integration: 'cdp', action: 'test' })
    let status: Awaited<ReturnType<NonNullable<CDPRoutesOptions['getCdpStatus']>>>
    try {
      status = await opts.getCdpStatus()
    } catch (err) {
      attempt.failed(err)
      throw err
    }
    if (status.connected) attempt.succeeded()
    else if (status.endpoint) attempt.failed(undefined, 'NETWORK')
    return reply.send(status)
  })

  // POST /cdp/screenshot — one-off screenshot query (not tied to a project/run)
  app.post('/cdp/screenshot', async (request, reply) => {
    if (!opts.onCdpScreenshot) throw notImplemented('CDP not configured')
    const parsed = cdpScreenshotRequestSchema.safeParse(request.body)
    if (!parsed.success) {
      throw validationError(parsed.error.issues[0]?.path[0] === 'query'
        ? 'query is required'
        : 'Use one supported browser target (chatgpt or cdp:chatgpt), or omit targets for ChatGPT.')
    }
    const { query, targets } = parsed.data
    // A queued query must not start after its caller gives up. A completed
    // request body can close before the response, so watch the reply socket.
    const controller = new AbortController()
    const cancel = () => controller.abort(conflict('The browser query was canceled before dispatch.', { reason: 'cdp-request-canceled' }))
    reply.raw.once('close', cancel)
    try {
      const results = await opts.onCdpScreenshot(query, targets, controller.signal)
      return reply.code(200).send({ results })
    } finally {
      reply.raw.off('close', cancel)
    }
  })

  // GET /projects/:name/runs/:runId/browser-diff — API vs Browser comparison
  app.get<{ Params: { name: string; runId: string } }>(
    '/projects/:name/runs/:runId/browser-diff',
    async (request, reply) => {
      const project = resolveProject(app.db, request.params.name)

      const { runId } = request.params

      // Verify run belongs to this project
      const run = app.db
        .select()
        .from(runs)
        .where(and(eq(runs.id, runId), eq(runs.projectId, project.id)))
        .get()
      if (!run) {
        const err = notFound('Run', runId)
        return reply.code(err.statusCode).send(err.toJSON())
      }

      // A plan-only query has a frozen execution but no tracked query ID.
      // Its text may be reused in other contexts within this same run.
      const snapshots = app.db
        .select({
          id: querySnapshots.id,
          runId: querySnapshots.runId,
          queryId: querySnapshots.queryId,
          queryText: querySnapshots.queryText,
          measurementExecutionId: querySnapshots.measurementExecutionId,
          location: querySnapshots.location,
          requestedContext: querySnapshots.requestedContext,
          supportedContext: querySnapshots.supportedContext,
          wrongSubjectTargetKeys: querySnapshots.wrongSubjectTargetKeys,
          model: querySnapshots.model,
          answerText: querySnapshots.answerText,
          citedUrls: querySnapshots.citedUrls,
          captureStatus: querySnapshots.captureStatus,
          provider: querySnapshots.provider,
          citationState: querySnapshots.citationState,
          retrievalStatus: querySnapshots.retrievalStatus,
          citedDomains: querySnapshots.citedDomains,
          screenshotPath: querySnapshots.screenshotPath,
          rawResponse: querySnapshots.rawResponse,
        })
        .from(querySnapshots)
        .where(eq(querySnapshots.runId, runId))
        .all()
      const attribution = createSnapshotPlanAttributor(app.db, project.id)(snapshots)
      const scope = (id: string) => {
        const result = attribution.get(id)
        return result?.kind === 'attributed' ? result.measurement : undefined
      }

      // Get query texts
      const queryRows = app.db
        .select({ id: queries.id, query: queries.query })
        .from(queries)
        .where(eq(queries.projectId, project.id))
        .all()
      const queryMap = new Map(queryRows.map(q => [q.id, q.query]))

      // Group snapshots by query, separate API (openai) from browser (cdp:chatgpt)
      const byQuery = new Map<string, {
        query: string
        api: typeof snapshots[number] | null
        browser: typeof snapshots[number] | null
      }>()

      for (const snap of snapshots) {
        if (!snap.measurementExecutionId && !snap.queryId) continue
        const key = snap.measurementExecutionId ? 'execution:' + snap.measurementExecutionId : 'query:' + snap.queryId
        const query = snap.queryText?.trim() || (snap.queryId && (queryMap.get(snap.queryId) ?? snap.queryId))
        if (!query) continue
        if (!byQuery.has(key)) byQuery.set(key, { query, api: null, browser: null })
        const entry = byQuery.get(key)!
        const evidence = { ...snap, citationState: readCitationState(snap) }
        if (snap.provider === 'cdp:chatgpt') {
          entry.browser = evidence
        } else if (snap.provider === 'openai') {
          entry.api = evidence
        }
      }

      // Build comparison results
      let agreed = 0
      let apiOnlyCited = 0
      let browserOnlyCited = 0
      let disagreed = 0
      let total = 0

      const queryResults = [...byQuery.values()].map(({ query, api, browser }) => {
        total++
        const apiCited = api?.citationState === CitationStates.cited
        const browserCited = browser?.citationState === CitationStates.cited

        let agreement: string
        if (!api && !browser) {
          agreement = 'no-data'
        } else if (!api) {
          agreement = 'no-api'
        } else if (!browser) {
          agreement = 'no-browser'
        } else if (!isCitationStateMeasured(api.citationState) || !isCitationStateMeasured(browser.citationState)) {
          agreement = 'no-data'
        } else if (apiCited && browserCited) {
          agreement = 'agree-cited'
          agreed++
        } else if (!apiCited && !browserCited) {
          agreement = 'agree-not-cited'
          agreed++
        } else if (apiCited && !browserCited) {
          agreement = 'api-only-cited'
          apiOnlyCited++
          disagreed++
        } else {
          agreement = 'browser-only-cited'
          browserOnlyCited++
          disagreed++
        }

        const parseGroundingSources = (snap: typeof snapshots[number] | null): GroundingSource[] => {
          if (!snap?.rawResponse) return []
          try {
            const raw = JSON.parse(snap.rawResponse) as { groundingSources?: GroundingSource[] }
            return raw.groundingSources ?? []
          } catch { return [] }
        }

        const executionId = (api ?? browser)?.measurementExecutionId
        return {
          query,
          ...(executionId ? { executionId } : {}),
          api: api ? {
            provider: api.provider,
            measurement: scope(api.id),
            citationState: api.citationState,
            citedDomains: api.citedDomains,
            groundingSources: parseGroundingSources(api),
          } : null,
          browser: browser ? {
            provider: browser.provider,
            measurement: scope(browser.id),
            citationState: browser.citationState,
            citedDomains: browser.citedDomains,
            groundingSources: parseGroundingSources(browser),
            screenshotUrl: browser.screenshotPath ? `${opts.routePrefix ?? '/api/v1'}/screenshots/${browser.id}` : undefined,
          } : null,
          agreement,
        }
      })

      return reply.send({
        summary: { total, agreed, apiOnly: apiOnlyCited, browserOnly: browserOnlyCited, disagreed },
        queries: queryResults,
      })
    },
  )
}
