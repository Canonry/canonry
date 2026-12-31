import { criterionOfCountry } from '@canonry/canonry-contracts'
import type { AnswerServiceBuiltRequest, AnswerServiceRequestInput } from '../../core/types.js'
import { DATAFORSEO_DEFAULT_COUNTRY, DATAFORSEO_LANGUAGE, DataForSeoProfiles } from './descriptor.js'

/** DataForSEO decodes `%` and `+` in a keyword, so both are escaped to reach the surface as written. */
function keyword(query: string): string {
  return query.replaceAll('%', '%25').replaceAll('+', '%2B')
}

/**
 * One live task: the query, a country as its Google location code, and the
 * language. The body is an array because DataForSEO takes a list of tasks.
 * Without a usable country the United States is sent and reported as not
 * sent, so the location is stored as ignored or not requested. ChatGPT is
 * asked to search the web; without that it can answer from memory.
 */
export function buildDataForSeoRequest({ query, profile, location }: AnswerServiceRequestInput): AnswerServiceBuiltRequest {
  const offered = location.sent?.country?.trim().toUpperCase()
  const offeredCode = offered ? criterionOfCountry(offered) : null
  return {
    request: {
      method: 'POST',
      path: `/v3/${profile.product}`,
      body: [{
        keyword: keyword(query),
        location_code: offeredCode ?? criterionOfCountry(DATAFORSEO_DEFAULT_COUNTRY),
        language_code: DATAFORSEO_LANGUAGE,
        ...(profile.id === DataForSeoProfiles.chatgpt ? { force_web_search: true } : {}),
      }],
    },
    sentLocation: offered && offeredCode !== null ? { country: offered } : null,
  }
}
