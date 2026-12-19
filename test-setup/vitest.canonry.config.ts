import path from 'node:path'
import { configDefaults, defineConfig } from 'vitest/config'
import { aggregateDefaults, isolatedTests, testFiles } from './workers.js'

// A named container keeps --project canonry selecting both groups. The forks
// that share modules must never own a provider budget, daemon or server,
// a native compiler closed by afterAll, or per-process telemetry state.
const root = path.resolve(import.meta.dirname, '../packages/canonry')
const isolated = isolatedTests(root, (file, source) =>
  /^(?:job-runner|provider|scheduler|daemon|update-check|bing-job|gsc-inspect|inspect-rate|sentiment|agent-session)|telemetry|server/.test(file)
  || /\b(?:JobRunner|ProviderRegistry|startServer|createServer|registerAeroFaux|sharedRateGate|setTelemetrySource)\b/.test(source)
  || /test-setup\/typescript|provider-execution-gate|discovery-native-fixture|mcp-gateway-fixture/.test(source)
  || /process\.env\s*=(?!=)/.test(source)
  || /definePropert(?:y|ies)\(process|process\.(?:on|once|removeListener|chdir|argv)\b/.test(source),
)

export default defineConfig({
  root,
  test: {
    name: 'canonry',
    ...aggregateDefaults,
    projects: [
      { test: { name: 'shared', include: testFiles, exclude: [...configDefaults.exclude, ...isolated], isolate: false } },
      { test: { name: 'isolated', include: isolated } },
    ],
  },
})
