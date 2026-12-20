import { describe, expect, it } from 'vitest'
import { parseVisibilityReportScopeErrorDetails } from '@canonry/canonry-contracts'
import { ApiError, apiErrorDetails } from '../src/api.js'
import { extractApiErrorInfo } from '../src/lib/extract-error-message.js'

const retiredMarket = { reason: 'retired-market', kind: 'market', key: 'coastal-maine' }

describe('apiErrorDetails', () => {
  it('keeps the original message and data on the dashboard error class', () => {
    const details = { reason: 'gsc-api-disabled', enableUrl: 'https://x' }
    const message = 'Search Console is disabled'
    const error = new ApiError(message, 403, 'FORBIDDEN', details)
    expect(extractApiErrorInfo(error)).toEqual({ message, code: 'FORBIDDEN', details })
    expect(apiErrorDetails(error)).toBe(details)
  })

  it('reads details from the envelope a generated query throws', () => {
    const thrown = { error: { code: 'VALIDATION_ERROR', message: 'Market "coastal-maine" is not in this frozen definition.', details: retiredMarket } }
    const details = apiErrorDetails(thrown)
    expect(details).toBe(retiredMarket)
    expect(parseVisibilityReportScopeErrorDetails(details)).toEqual({ reason: 'retired-market', kind: 'market', key: 'coastal-maine' })
  })

  it('leaves the meaning of details to the typed parser', () => {
    const disabledApi = { reason: 'gsc-api-disabled', enableUrl: 'https://console.cloud.google.com/apis/library', projectNumber: '123' }
    const thrown = { error: { code: 'FORBIDDEN', message: 'Search Console API is disabled.', details: disabledApi } }
    const details = apiErrorDetails(thrown)
    expect(details).toBe(disabledApi)
    expect(parseVisibilityReportScopeErrorDetails(details)).toBeUndefined()
  })
})
