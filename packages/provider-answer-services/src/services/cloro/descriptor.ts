import {
  CostBases,
  DisclosedModelKinds,
  ProviderWorkflows,
  SourceRelationships,
  type AnswerServiceDescriptor,
  type AnswerServiceProfile,
  type AnswerServiceProfileCapabilities,
  type DisclosedModelKind,
} from '@canonry/canonry-contracts'
import { sourcesRelationship } from './parse.js'

/**
 * cloro sync monitor endpoints (`POST https://api.cloro.dev/v1/monitor/<surface>`),
 * documented in cloro's API reference (`vendorDocsUrl`): the OpenAPI spec,
 * the monitor and per-surface endpoint pages, and the guides `providers`,
 * `error-handling`, `billing` and `authentication`.
 * cloro returns the answer that a logged-out visitor sees on one AI surface.
 * Each profile is one surface and one endpoint; the request is the same for all.
 */

/** cloro requires `country`. It is sent when no usable location is offered and recorded as the service default. */
export const CLORO_DEFAULT_COUNTRY = 'US'

/**
 * Logged out, Meta AI ends some "best X" product prompts without an answer.
 * cloro then returns HTTP 500 (`Maximum retries exceeded`), the same unbilled
 * error it returns when Meta AI is down, and a retry of the same prompt does
 * not help. On the Meta AI profile a 500 is therefore not proof of an outage:
 * the query stays unmeasured and the sweep goes on. After this many 500s in a
 * row, the sweep stops calling Meta AI, so an outage cannot use up a large
 * basket. A Meta AI answer resets the count.
 */
export const CLORO_META_AI_MAX_500_IN_A_ROW = 5

function capabilities(id: string, disclosedModelKind: DisclosedModelKind, maxQueryChars: number): AnswerServiceProfileCapabilities {
  return {
    groundedAnswer: true,
    textGeneration: false,
    structuredOutput: false,
    evidence: {
      // `citationPills` are the citations shown inline in the answer.
      // `sources` are answer support on ChatGPT, Gemini, Google AI Mode and
      // Meta AI ("the pages ChatGPT used for the answer", "the citations behind
      // the answer", "the web pages that Meta AI found for the answer") and
      // page reads on Bing AI Mode ("first the pages Bing read,
      // then any other page that a citation chip links").
      // Neither carries character offsets into `text`.
      relationships: [SourceRelationships['explicit-citation'], sourcesRelationship(id)],
      spans: false,
      // No search events are reported; only the returned sources show retrieval.
      retrievalObservability: 'sources',
      // Pill URLs are documented as direct. AI Mode keeps Google's redirect in a separate `redirectLink`.
      directUrls: true,
    },
    // `country` routes the request through a proxy in that country. The
    // surface decides how much the location changes the answer. `state`
    // costs +2 credits and is not sent.
    location: { granularity: 'country', strength: 'hint', serviceDefault: { country: CLORO_DEFAULT_COUNTRY } },
    filters: { includeDomains: 'none', excludeDomains: 'none' },
    // "`prompt`: 1–10,000 characters". Bing AI Mode accepts 3,500.
    maxQueryChars,
    disclosedModelKind,
    // The response body carries no amount. cloro bills in credits and reports
    // the charge only in the `X-Credits-Charged` header.
    costBasis: CostBases.unknown,
  }
}

function profile(input: { id: string; displayName: string; description: string; endpoint?: string; maxQueryChars?: number; disclosedModelKind?: DisclosedModelKind }): AnswerServiceProfile {
  return {
    id: input.id,
    displayName: input.displayName,
    description: input.description,
    // The path after `/v1/`. It is `monitor/<profile id>` unless the endpoint has a different name.
    product: input.endpoint ?? `monitor/${input.id}`,
    execution: 'sync',
    transport: 'json',
    // cloro asks for a client timeout of at least 5 minutes: it starts no new
    // attempt after 5 minutes, but an attempt that is running can still
    // finish and be charged. One more minute is kept as headroom.
    timeoutMs: 360_000,
    // The request names no model; the surface chooses it.
    requestedServiceModel: null,
    settings: {},
    requestPolicyVersion: 'cloro-monitor-v1',
    capabilities: capabilities(input.id, input.disclosedModelKind ?? DisclosedModelKinds.unknown, input.maxQueryChars ?? 10_000),
    workflows: [ProviderWorkflows.research, ProviderWorkflows.snapshot, ProviderWorkflows['visibility-sweep']],
  }
}

export const cloroDescriptor: AnswerServiceDescriptor = {
  id: 'cloro',
  displayName: 'cloro',
  keyUrl: 'https://dashboard.cloro.dev/api-keys',
  vendorDocsUrl: 'https://cloro.dev/docs/api-reference/introduction',
  docsPath: 'docs/providers/answer-services/cloro.md',
  auth: { scheme: 'bearer' },
  baseUrl: 'https://api.cloro.dev',
  settings: {
    fields: [{ key: 'apiKey', kind: 'secret', required: true, env: 'CLORO_API_KEY', label: 'API key' }],
    allowBaseUrl: false,
    allowModel: false,
    // `GET /v1/credits` is free (0 credits) and answers 401 for a bad key.
    keyCheck: { method: 'GET', path: '/v1/credits' },
  },
  // The Free plan allows 1 concurrent request; a second one gets a 429.
  defaultQuota: { maxConcurrency: 1, maxRequestsPerMinute: 10, maxRequestsPerDay: 1000 },
  // cloro charges only for a 200, so an error is never billed. 429 and 503
  // are rejections to retry after a wait. A 500 comes after cloro has
  // already retried up to 5 attempts, so it is not retried again.
  retry: { statuses: [429, 503] },
  parserVersion: 'cloro-monitor-1',
  profiles: [
    profile({ id: 'chatgpt', displayName: 'ChatGPT', description: 'The ChatGPT answer a logged-out visitor sees, with web search.', disclosedModelKind: DisclosedModelKinds['foundation-model'] }),
    profile({ id: 'gemini', displayName: 'Gemini', description: 'The Gemini answer a logged-out visitor sees.' }),
    profile({ id: 'aimode', displayName: 'Google AI Mode', description: 'The Google AI Mode answer a logged-out visitor sees.' }),
    // cloro measures the 3,500 limit after URL encoding, so a query in a
    // non-Latin script can get a 400 with fewer characters.
    profile({ id: 'bing-aimode', displayName: 'Bing AI Mode', description: 'The Bing AI Mode answer a logged-out visitor sees.', endpoint: 'monitor/bing/aimode', maxQueryChars: 3_500 }),
    // A 500 from this profile is ambiguous: see CLORO_META_AI_MAX_500_IN_A_ROW.
    profile({ id: 'meta-ai', displayName: 'Meta AI', description: 'The Meta AI answer a logged-out visitor sees.' }),
  ],
}
