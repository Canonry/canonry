import { afterAll } from 'vitest'
import { __resetBingThrottleCooldownForTest } from '@canonry/canonry-integration-bing'
import { __resetBingCrawlIssuesCacheForTest } from '../../../api-routes/src/bing.js'
import { resetApiHostProbeCacheForTest } from '../../../api-routes/src/api-host-probe.js'
import { __resetBingJobLanesForTest } from '../../src/bing-job-lane.js'
import { resetRateGatesForTest } from '../../src/inspect-rate-gate.js'
import { resetSharedProviderExecutionGates } from '../../src/provider-execution-gate.js'
import { resetServerUpdateCheckCache } from '../../src/update-check.js'

// The shared sandbox runs first. Vitest unwinds hooks in reverse order, so
// the file's servers and schedulers have stopped before their budgets reset.
// Within a file, concurrent calls and restarts still use the real gates.
afterAll(async () => {
  await resetServerUpdateCheckCache()
  resetSharedProviderExecutionGates()
  resetRateGatesForTest()
  __resetBingJobLanesForTest()
  __resetBingThrottleCooldownForTest()
  __resetBingCrawlIssuesCacheForTest()
  resetApiHostProbeCacheForTest()
})
