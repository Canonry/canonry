import { expect, it } from 'vitest'
import { gscReportValidationError } from '../src/google.js'

it('permits device on multimodal Search and Google News but excludes unsupported Discover and News breakdowns', () => {
  const device = { dimension: 'device', scope: 'generativeAi' } as const
  expect(gscReportValidationError({ ...device, type: 'webMultimodal' })).toBeNull()
  expect(gscReportValidationError({ ...device, type: 'discover' })).toMatch(/device/)
  expect(gscReportValidationError({ ...device, scope: 'overall', type: 'googleNews' })).toBeNull()
  for (const type of ['googleNews', 'discover', 'webMultimodal'] as const) {
    expect(gscReportValidationError({ scope: 'overall', type, dimension: 'query' })).toMatch(/queries/)
    expect(gscReportValidationError({ scope: 'overall', type, dimension: 'country' })).toBeNull()
  }
})
