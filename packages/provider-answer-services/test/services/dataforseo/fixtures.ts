/**
 * DataForSEO fixtures. Documentation-derived, not captured: the bodies follow
 * the response tables of the ChatGPT and Gemini LLM Scraper live endpoints and
 * the Google AI Mode live endpoint, and the error table in the appendix
 * (docs.dataforseo.com/v3/ai_optimization/chat_gpt/llm_scraper/live/advanced,
 * .../gemini/llm_scraper/live/advanced, /v3/serp/google/ai_mode/live/advanced
 * and /v3/appendix/errors, read December 26, 2026). No request was sent to
 * DataForSEO. Domains, ids and amounts are invented examples.
 */
import { SAMPLE_LOCATION, type ConformanceFixtures, type ConformanceResponse } from '../../conformance.js'

const SOURCE = 'Documentation-derived from the DataForSEO v3 LLM Scraper, Google AI Mode and errors pages at docs.dataforseo.com; not captured from a live response.'

export const TASK_ID = '12261530-1535-0613-0000-7d1c5a0c9f3e'
export const ANSWER = 'Acme Roofing is a well reviewed roofing contractor in Springfield. Summit Roof Co. is another option.'
export const ACME_URL = 'https://www.acme-roofing.example/services'
export const REVIEWS_URL = 'https://roofing-reviews.example/springfield/best-roofers'
export const DIRECTORY_URL = 'https://directory.example/roofers'

const source = (url: string, title: string) => ({
  type: 'chat_gpt_source', title, snippet: 'Roof repair in Springfield.', domain: new URL(url).hostname, url,
  thumbnail: null, source_name: 'Example', publication_date: null, markdown: null,
})

const shared = (type: string) => ({
  keyword: 'best roofing contractor near me', location_code: 2840, language_code: 'en',
  check_url: 'https://chatgpt.example/share', datetime: '2026-12-26 15:30:42 +00:00', se_results_count: 0, item_types: [type],
})

export const chatgptResult = (overrides: Record<string, unknown> = {}) => ({
  ...shared('chat_gpt_text'), model: 'gpt-5-3', markdown: ANSWER,
  search_results: [source(ACME_URL, 'Roof repair and replacement services'), source(DIRECTORY_URL, 'Roofers near you')],
  sources: [source(ACME_URL, 'Roof repair and replacement services'), { ...source(REVIEWS_URL, 'Best roofers in Springfield'), publication_date: '2026-08-21 00:00:00 +00:00' }],
  fan_out_queries: ['roofing contractors springfield reviews'], brand_entities: [{ type: 'chat_gpt_brand_entity', title: 'Acme Roofing', category: 'company', markdown: null, urls: null }],
  items_count: 1, items: [{ type: 'chat_gpt_text', rank_group: 1, rank_absolute: 1, markdown: ANSWER, sources: [], brand_entities: [] }],
  ...overrides,
})

export const geminiResult = (overrides: Record<string, unknown> = {}) => ({
  ...shared('gemini_text'), model: 'Fast', markdown: ANSWER, sources: [source(ACME_URL, 'Roof repair and replacement services')],
  items_count: 1, items: [{ type: 'gemini_text', rank_group: 1, rank_absolute: 1, markdown: ANSWER, sources: [] }], ...overrides,
})

const reference = (url: string, title: string) => ({ type: 'ai_overview_reference', source: 'Example', domain: new URL(url).hostname, url, title, text: 'Roof repair in Springfield.' })

/** The first reference is repeated on a nested element, which also carries one of its own. */
export const aiModeResult = () => ({
  ...shared('ai_overview'), type: 'ai_mode', se_domain: 'google.com', items_count: 1,
  items: [{
    type: 'ai_overview', rank_group: 1, rank_absolute: 1, markdown: ANSWER,
    items: [{ type: 'ai_overview_element', title: null, text: ANSWER, markdown: ANSWER, links: null, images: null, references: [reference(ACME_URL, 'Roof repair and replacement services'), reference(REVIEWS_URL, 'Best roofers in Springfield')] }],
    references: [reference(ACME_URL, 'Roof repair and replacement services')],
  }],
})

export function envelope(result: Record<string, unknown> | null, task: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    version: '0.1.20261201', status_code: 20000, status_message: 'Ok.', time: '31.2 sec.', cost: 0.004, tasks_count: 1, tasks_error: 0,
    tasks: [{
      id: TASK_ID, status_code: 20000, status_message: 'Ok.', time: '31.1 sec.', cost: 0.004, result_count: result ? 1 : 0,
      path: ['v3'], data: { language_code: 'en', location_code: 2840 }, result: result ? [result] : null, ...task,
    }],
  }
}

const answer = (result: Record<string, unknown>): ConformanceResponse => ({ json: envelope(result) })
const failedTask = (code: number, message: string): ConformanceResponse => ({ json: envelope(null, { status_code: code, status_message: message, cost: 0 }) })
const httpError = (status: number, code: number, message: string, headers: Record<string, string> = {}): ConformanceResponse => ({
  status, headers, json: { version: '0.1.20261201', status_code: code, status_message: message, time: '0 sec.', cost: 0, tasks_count: 0, tasks_error: 0, tasks: null },
})

export const DATAFORSEO_CONFORMANCE_FIXTURES: ConformanceFixtures = {
  service: 'dataforseo',
  cases: {
    // A page ChatGPT's search returned but the answer did not use is never a cited domain.
    'sources-not-cited': {
      source: SOURCE, profile: 'chatgpt', responses: [answer(chatgptResult())],
      expect: {
        outcome: 'complete', answerText: ANSWER, citedDomains: ['acme-roofing.example', 'roofing-reviews.example'],
        relationships: { 'answer-support': 2, 'search-result': 2 }, retrievalStatus: 'used', disclosedModel: 'gpt-5-3', costBasis: 'reported', requests: 1,
      },
    },
    'empty-sources': {
      source: SOURCE, profile: 'gemini', responses: [answer(geminiResult({ sources: null }))],
      expect: { outcome: 'complete', citedDomains: [], relationships: {}, retrievalStatus: 'unknown', disclosedModel: 'Fast' },
    },
    // HTTP 200 with the failure in the task, and never sent again.
    failed: {
      source: SOURCE, profile: 'aimode', responses: [failedTask(40102, 'No Search Results.'), answer(aiModeResult())],
      expect: { outcome: 'failed', requests: 1 },
    },
    'unknown-model': {
      source: SOURCE, profile: 'aimode', responses: [answer(aiModeResult())],
      expect: { outcome: 'complete', disclosedModel: null, relationships: { 'answer-support': 2 } },
    },
    'long-query': {
      source: SOURCE, profile: 'aimode', query: 'a'.repeat(701), responses: [answer(aiModeResult())],
      expect: { outcome: 'refused-before-request' },
    },
    'unsupported-location': {
      source: SOURCE, profile: 'chatgpt', location: SAMPLE_LOCATION, responses: [answer(chatgptResult())],
      expect: { outcome: 'complete', locationStatus: 'partial', sentLocation: { country: 'US' } },
    },
    'http-401': {
      source: SOURCE, profile: 'chatgpt', responses: [httpError(401, 40100, 'You are not Authorized to Access this Resource.')],
      expect: { outcome: 'http-error', httpStatus: 401, requests: 1 },
    },
    'http-429': {
      source: SOURCE, profile: 'gemini', responses: [httpError(429, 40202, 'Rate limit per minute exceeded.', { 'retry-after': '0' }), answer(geminiResult())],
      expect: { outcome: 'complete', requests: 2 },
    },
    // The task may have been charged, so it is not sent again.
    'http-5xx': {
      source: SOURCE, profile: 'chatgpt', responses: [httpError(500, 50000, 'Internal Error.'), answer(chatgptResult())],
      expect: { outcome: 'http-error', httpStatus: 500, requests: 1 },
    },
  },
  notApplicable: {
    'explicit-citations': 'DataForSEO lists the pages an answer cites or relies on beside it, with no character offsets into the text, so they are answer support.',
    partial: 'The live endpoints document no partial answer: a task either finished (20000) or failed with a status code.',
    pending: 'The live endpoints answer in the same request. The separate task_post method, which returns a job, is not used.',
    'http-403': 'The errors page documents HTTP 401, 402, 404 and 500 only. Refusals such as a missing plan arrive as HTTP 200 with a task status code.',
  },
}
