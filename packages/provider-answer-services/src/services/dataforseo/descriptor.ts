import {
  CostBases,
  DisclosedModelKinds,
  ProviderWorkflows,
  SourceRelationships,
  type AnswerServiceDescriptor,
  type AnswerServiceProfile,
  type DisclosedModelKind,
  type SourceRelationship,
} from '@canonry/canonry-contracts'

/**
 * DataForSEO live answers (`vendorDocsUrl`): the ChatGPT and Gemini LLM
 * Scraper live endpoints and Google AI Mode live. Each returns the answer a
 * logged-out visitor sees on one AI surface. The stored prompt database (LLM
 * Mentions) is not used: it does not ask the tracked query.
 */

/** DataForSEO requires a location. The United States is sent when none is offered and recorded as the service default. */
export const DATAFORSEO_DEFAULT_COUNTRY = 'US'

/** DataForSEO requires a language, and a tracked query carries none. */
export const DATAFORSEO_LANGUAGE = 'en'

export const DataForSeoProfiles = { chatgpt: 'chatgpt', gemini: 'gemini', aimode: 'aimode' } as const

function profile(input: {
  id: string
  displayName: string
  description: string
  product: string
  maxQueryChars: number
  relationships: readonly SourceRelationship[]
  disclosedModelKind: DisclosedModelKind
  settings?: AnswerServiceProfile['settings']
}): AnswerServiceProfile {
  return {
    id: input.id,
    displayName: input.displayName,
    description: input.description,
    product: input.product,
    execution: 'sync',
    transport: 'json',
    // DataForSEO documents up to 120 seconds for a live scrape. One more minute is headroom, because a request that is cut off may still be charged.
    timeoutMs: 180_000,
    // The request names no model; the surface chooses it.
    requestedServiceModel: null,
    settings: { language: DATAFORSEO_LANGUAGE, ...input.settings },
    requestPolicyVersion: 'dataforseo-live-v1',
    capabilities: {
      groundedAnswer: true,
      textGeneration: false,
      structuredOutput: false,
      evidence: {
        relationships: input.relationships,
        spans: false,
        // Only the returned sources (and, on ChatGPT, search results) show retrieval.
        retrievalObservability: 'sources',
        directUrls: true,
      },
      // A country is sent as its Google location code. The surface decides how much it changes the answer.
      location: { granularity: 'country', strength: 'hint', serviceDefault: { country: DATAFORSEO_DEFAULT_COUNTRY } },
      filters: { includeDomains: 'none', excludeDomains: 'none' },
      maxQueryChars: input.maxQueryChars,
      disclosedModelKind: input.disclosedModelKind,
      // Every task carries the amount charged for it, in USD.
      costBasis: CostBases.reported,
    },
    workflows: [ProviderWorkflows.research, ProviderWorkflows.snapshot, ProviderWorkflows['visibility-sweep']],
  }
}

export const dataForSeoDescriptor: AnswerServiceDescriptor = {
  id: 'dataforseo',
  displayName: 'DataForSEO',
  keyUrl: 'https://app.dataforseo.com/api-access',
  vendorDocsUrl: 'https://docs.dataforseo.com/v3/ai_optimization/overview/',
  docsPath: 'docs/providers/answer-services/dataforseo.md',
  auth: { scheme: 'basic' },
  baseUrl: 'https://api.dataforseo.com',
  settings: {
    fields: [{ key: 'apiKey', kind: 'secret', required: true, env: 'DATAFORSEO_API_KEY', label: 'API login:password' }],
    allowBaseUrl: false,
    allowModel: false,
    // Account data is free, and a wrong login or password answers HTTP 401.
    keyCheck: { method: 'GET', path: '/v3/appendix/user_data' },
  },
  defaultQuota: { maxConcurrency: 2, maxRequestsPerMinute: 10, maxRequestsPerDay: 1000 },
  // An HTTP 429 is a gateway refusal, sent before any charge. A 500 or a lost response may have been charged.
  retry: { statuses: [429] },
  parserVersion: 'dataforseo-live-1',
  profiles: [
    profile({
      id: DataForSeoProfiles.chatgpt,
      displayName: 'ChatGPT',
      description: 'The ChatGPT answer a logged-out visitor sees, with web search.',
      product: 'ai_optimization/chat_gpt/llm_scraper/live/advanced',
      maxQueryChars: 2_000,
      relationships: [SourceRelationships['answer-support'], SourceRelationships['search-result']],
      disclosedModelKind: DisclosedModelKinds['foundation-model'],
      settings: { forceWebSearch: true },
    }),
    profile({
      id: DataForSeoProfiles.gemini,
      displayName: 'Gemini',
      description: 'The Gemini answer a logged-out visitor sees.',
      product: 'ai_optimization/gemini/llm_scraper/live/advanced',
      maxQueryChars: 2_000,
      relationships: [SourceRelationships['answer-support']],
      // Gemini names the mode a visitor picks ("Fast"), not a model.
      disclosedModelKind: DisclosedModelKinds['service-tier'],
    }),
    profile({
      id: DataForSeoProfiles.aimode,
      displayName: 'Google AI Mode',
      description: 'The Google AI Mode answer a logged-out visitor sees.',
      product: 'serp/google/ai_mode/live/advanced',
      maxQueryChars: 700,
      relationships: [SourceRelationships['answer-support']],
      disclosedModelKind: DisclosedModelKinds.unknown,
    }),
  ],
}
