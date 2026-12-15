import { createHash } from 'node:crypto'
import { asRecord, normalizeHostname, validationError } from '@canonry/canonry-contracts'
import { WebAnalyticsHttpError } from '../../core/http.js'
import type { WebAnalyticsConnection, WebAnalyticsDateRange, WebAnalyticsProviderDefinition, WebAnalyticsRequestContext } from '../../core/types.js'
import { posthogDescriptor } from './descriptor.js'
import { parseSessionReport, REPORT_LIMIT, sessionQuery } from './report.js'

const FRESHNESS_SECONDS = 900

/** A setup request is authorized only by a distinct, transient key on connect. */
function endpoint(connection: WebAnalyticsConnection, context: WebAnalyticsRequestContext) {
  const { projectId, region, host } = connection.settings
  const { apiKey, createEndpointKey } = connection.credentials
  if (!/^[1-9]\d*$/.test(projectId) || !Number.isSafeInteger(Number(projectId))) {
    throw validationError('Use the numeric PostHog project ID.', { field: 'projectId' })
  }
  if (host && normalizeHostname(host) !== host) {
    throw validationError('Use an exact lowercase entry hostname without a scheme or path.', { field: 'host' })
  }
  if (region !== 'us' && region !== 'eu') throw validationError('Use the US or EU PostHog Cloud region.', { field: 'region' })
  if (!apiKey || /\s/.test(apiKey) || (createEndpointKey && (/\s/.test(createEndpointKey) || createEndpointKey === apiKey))) {
    throw validationError('Supply a read key and, only to create the Endpoint, a separate one-time write key.', { reason: 'posthog-invalid-keys' })
  }

  const base = `https://${region}.posthog.com/api/projects/${projectId}/endpoints/`
  const omitPages = connection.settings.landingPages === 'omit'
  const query = sessionQuery(context.aiSourceFragments, host, omitPages)
  // A new report definition (including new engine fragments) can be provisioned
  // alongside the old one. Never patch a customer-owned Endpoint in place.
  const name = `canonry_ai_sessions_v1_${createHash('sha256').update(query).digest('hex').slice(0, 12)}`
  const request = (operation: string, path: string, key: string) => ({
    operation, url: base + path, headers: { Authorization: `Bearer ${key}` }, redactErrors: true,
  })

  // Check the pinned definition before reading results, even after reconnect:
  // an operator can delete and recreate an Endpoint under the same name.
  async function inspect(): Promise<string | undefined> {
    let response: unknown
    try {
      response = await context.getJson(request('inspect Endpoint', `${name}/?version=1`, apiKey))
    } catch (error) {
      if (error instanceof WebAnalyticsHttpError && error.status === 404) return undefined
      throw error
    }
    const result = asRecord(response)
    const saved = asRecord(result?.query)
    if (result?.name !== name || (result.version ?? result.current_version) !== 1 || result.is_active !== true
      || typeof result.version_created_at !== 'string' || !Number.isFinite(Date.parse(result.version_created_at))
      || result.endpoint_is_active === false || result.is_materialized !== false || result.data_freshness_seconds !== FRESHNESS_SECONDS
      || saved?.kind !== 'HogQLQuery' || saved.query !== query || saved.modifiers != null || saved.connectionId != null
      || saved.limit != null || saved.offset != null || saved.executionTarget != null || saved.sendRawQuery === true) {
      throw validationError(`PostHog Endpoint ${name} is inactive or has a different definition. Check version 1 in PostHog, with materialization off and 15-minute freshness. Canonry will not overwrite it.`, { reason: 'posthog-endpoint-mismatch' })
    }
    return result.version_created_at
  }

  async function read(range?: WebAnalyticsDateRange) {
    let versionCreatedAt = await inspect()
    if (!versionCreatedAt) {
      if (!context.createJson || !createEndpointKey) {
        throw validationError(`PostHog Endpoint ${name} was not found. Check the project and region, then reconnect with createEndpointKey to authorize creation.`, { reason: 'posthog-endpoint-missing' })
      }
      try {
        await context.createJson(request('create Endpoint', '', createEndpointKey), {
          name, query: { kind: 'HogQLQuery', query }, is_materialized: false, data_freshness_seconds: FRESHNESS_SECONDS,
          description: 'Canonry AI referrals by entry page and daily web session totals.',
        })
      } catch (error) {
        // A concurrent connect may have won, or the response may have been
        // lost after creation. Reconcile by name without replaying the POST.
        if (error instanceof WebAnalyticsHttpError && (error.isAuthFailure || error.status === 429)) throw error
        versionCreatedAt = await inspect()
        if (!versionCreatedAt) throw error
      }
      versionCreatedAt ??= await inspect()
      if (!versionCreatedAt) throw validationError('The created PostHog Endpoint is unavailable to the read key. Check its project and access.', { reason: 'posthog-endpoint-unverified' })
    }
    const result = await context.getJson(request('read sessions', `${name}/run/?version=1&limit=${REPORT_LIMIT}`, apiKey))
    const executedAt = asRecord(result)?.endpoint_version_created_at
    if (executedAt !== versionCreatedAt) {
      throw validationError('PostHog replaced the Endpoint during the read. Verify the connection again.', { reason: 'posthog-endpoint-replaced' })
    }
    return parseSessionReport(result, name, range, omitPages)
  }

  return { name, read }
}

export const posthogProvider: WebAnalyticsProviderDefinition = {
  descriptor: posthogDescriptor,
  setupCredentialKeys: ['createEndpointKey'],
  sameTraffic: (left, right) => left.settings.projectId === right.settings.projectId && left.settings.region === right.settings.region
    && (!left.settings.host || !right.settings.host || left.settings.host === right.settings.host),
  verify: async (connection, context) => {
    const report = endpoint(connection, context)
    const { dailyTotals } = await report.read()
    const seen = dailyTotals.length > 0
    return {
      trackedEventSeen: seen,
      notes: [
        `Verified PostHog Endpoint ${report.name} (version 1) with the read key.`,
        ...(!seen ? ['No recent web sessions. Check page-view collection and the entry host.'] : []),
      ],
    }
  },
  fetchAiReferrals: (connection, range, context) => endpoint(connection, context).read(range),
}
