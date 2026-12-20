import path from 'node:path'
import { configDefaults, defineConfig } from 'vitest/config'
import { aggregateDefaults, isolatedTests, testFiles } from './workers.js'

const root = path.resolve(import.meta.dirname, '../packages/canonry')

// These suites own their servers and schedulers. They can reuse imports
// because they close resources first and the worker resets provider budgets
// and caches between files. New runtime suites must opt in after review.
const runtimeSuites = new Set([
  'ads-planning-reads', 'agent-admin-only', 'agent-openrouter-gate', 'agent-viewer-lane', 'analytics',
  'backfill-provider-data', 'bing-commands', 'bing-inspect-sitemap', 'bing-job-lane', 'bing-read-commands',
  'bootstrap-provider-reload', 'citation-social-command', 'citation-urls-command', 'cli-citations',
  'cli-content', 'cli-format', 'cli-run-contract', 'competitor-aliases-cli',
  'competitor-aliases-server-hook', 'competitor-auto-alias-mode-server', 'competitor-auto-alias-runner',
  'competitor-auto-aliases-cli', 'dashboard-session-restart', 'demo-server', 'discover-commands',
  'doctor-agent-provider-disclosure', 'ga-attribution', 'ga-search-landing-pages-parity', 'gbp-commands',
  'google-commands', 'google-marketing-doctor', 'google-marketing-project-delete', 'google-public-url',
  'gsc-inspect-paced', 'gsc-inspect-sitemap', 'hosted-onboarding', 'indexnow-cli', 'inspect-rate-gate',
  'intelligence-service', 'job-runner-batch', 'job-runner-batch-ingest',
  'job-runner-citation-measurability', 'job-runner-claude-tool-choice',
  'job-runner-competitor-alias-edits', 'job-runner-competitor-aliases', 'job-runner-concurrency',
  'job-runner-finalize', 'job-runner-measurement-plan', 'job-runner-measurement-v2', 'job-runner-muse',
  'job-runner-openrouter', 'job-runner-owned-domains', 'job-runner-planless-identity',
  'job-runner-planned-answers', 'job-runner-record-slot', 'job-runner-retrieval-contract',
  'job-runner-runtime-controls', 'job-runner-scoped-queries', 'job-runner-served-model',
  'job-runner-simple-definition', 'job-runner-skipped-providers', 'journeys-commands',
  'legacy-session-access', 'location-commands', 'mcp-http-transport', 'mcp-logs-compat', 'mcp-registry',
  'mcp-research-access', 'mcp-stdio', 'muse-wiring', 'named-accounts-server', 'notify-update-cli',
  'operational-logging', 'operations-server-smoke', 'plan-competitors', 'project-delete-provider-batches',
  'provider-batch-config', 'provider-batch-poller', 'provider-model-catalog', 'query', 'research-recovery',
  'research-runner', 'run-cancel-command', 'run-fill', 'run-identity-repair', 'run-usage-telemetry',
  'scheduled-batch-sweep', 'scheduled-sync-server', 'scheduler', 'scheduler-basket-mint',
  'scheduler-batch-dispatch', 'scheduler-cas', 'scheduler-measurement-plan',
  'scheduler-provider-account-guard', 'scheduler-recurrence', 'scheduler-rollback',
  'scheduler-slot-telemetry', 'scheduler-startup-server', 'scheduler-unrunnable-cron',
  'sentiment-openrouter', 'sentiment-worker', 'server-agent-disabled', 'server-config-refusals',
  'server-embed', 'server-host-validation', 'server-install-state', 'server-listen-lifecycle',
  'server-not-found-machine-paths', 'server-provider-connection-test', 'server-provider-reload',
  'server-provider-reload-batches', 'server-provider-settings', 'session-setup-authority',
  'session-setup-token', 'site-audit-recovery', 'sync-claim-server', 'sync-outcome', 'sync-outcome-server',
  'telemetry-disabled-server', 'topics-cli', 'traffic-commands', 'wordpress-commands',
])

// No shared runtime state, e.g. a local HTTP stub named createServer.
const statelessSuites = new Set([
  'agent-request-headers', 'client-measurement-v2', 'competitor-older-server-cli',
  'discover-older-server-cli', 'health-webhook-delivery', 'job-runner-competitors',
  'mcp-server-instructions', 'provider-failure-breaker', 'provider-healthcheck-abort',
  'provider-location-capability', 'provider-model-discovery', 'provider-registration',
  'provider-settings-cli-output', 'research-limit-cli-error', 'sentiment-config', 'sentiment-mcp',
  'sentiment-mcp-compat', 'server-shutdown', 'sitemap-parser', 'stored-only-entrypoint',
])

const runtime: string[] = []
const isolated = isolatedTests(root, (file, source) => {
  // isolatedTests keeps module mocks in fresh forks regardless of the lists.
  if (/\b(?:registerAeroFaux|setTelemetrySource)\b/.test(source)
    || /test-setup\/typescript|discovery-native-fixture|mcp-gateway-fixture/.test(source)
    || /process\.env\s*=(?!=)/.test(source)
    || /definePropert(?:y|ies)\(process|process\.(?:on|once|removeListener|chdir|argv)\b/.test(source)) return true

  const name = file.replace(/\.test\.tsx?$/, '')
  if (runtimeSuites.has(name)) {
    runtime.push(`test/${file}`)
    return false
  }
  if (/\b(?:JobRunner|ProviderRegistry|startServer|sharedRateGate)\b|provider-execution-gate/.test(source)) return true
  if (statelessSuites.has(name) && !source.includes('/src/server.js')) return false
  return /^(?:job-runner|provider|scheduler|daemon|update-check|bing-job|gsc-inspect|inspect-rate|sentiment|agent-session)|telemetry|server/.test(file)
    || /\bcreateServer\b/.test(source)
})

export default defineConfig({
  root,
  test: {
    name: 'canonry',
    ...aggregateDefaults,
    projects: [
      { test: { name: 'shared', include: testFiles, exclude: [...configDefaults.exclude, ...isolated, ...runtime], isolate: false } },
      {
        test: {
          name: 'runtime',
          include: runtime,
          isolate: false,
          setupFiles: [path.join(root, 'test/helpers/runtime-worker.ts')],
          sequence: { setupFiles: 'list' },
        },
      },
      { test: { name: 'isolated', include: isolated } },
    ],
  },
})
