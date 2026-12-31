import path from 'node:path'
import { configDefaults, defineConfig } from 'vitest/config'
import { aggregateDefaults, isolatedTests, testFiles, vmPool } from './workers.js'

const root = path.resolve(import.meta.dirname, '../packages/canonry')

// These suites own their servers and schedulers. They can reuse imports
// because they close resources first and the worker resets provider budgets
// and caches between files. New runtime suites must opt in after review.
const runtimeSuites = new Set([
  'activation-telemetry', 'ads-planning-reads', 'agent-admin-only', 'agent-analyst-replay',
  'agent-compaction', 'agent-openrouter-gate', 'agent-openrouter-live-models',
  'agent-pi-runtime-upgrade', 'agent-progressive-runtime', 'agent-prompt-only', 'agent-remote-mcp',
  'agent-session', 'agent-session-registry', 'agent-turn-context', 'agent-turn-telemetry',
  'agent-viewer-lane', 'analytics', 'backfill-provider-data', 'bing-commands', 'bing-inspect-sitemap',
  'bing-job-lane', 'bing-read-commands', 'bootstrap-provider-reload', 'citation-social-command',
  'citation-urls-command', 'cli-citations', 'cli-content', 'cli-format', 'cli-operator-contract',
  'cli-operator-installation', 'cli-operator-schedules', 'cli-run-contract', 'competitor-aliases-cli',
  'competitor-aliases-server-hook', 'competitor-auto-alias-mode-server',
  'competitor-auto-alias-runner', 'competitor-auto-aliases-cli',
  'dashboard-session-restart', 'demo-server', 'discover-commands', 'discovery-native',
  'discovery-native-product-reproduction', 'discovery-run', 'doctor-agent-provider-disclosure',
  'ga-attribution', 'ga-search-landing-pages-parity', 'gbp-commands', 'google-commands',
  'google-marketing-doctor', 'google-marketing-project-delete', 'google-public-url',
  'gsc-inspect-paced', 'gsc-inspect-sitemap', 'hosted-onboarding', 'index', 'indexnow-cli',
  'inspect-rate-gate', 'intelligence-service', 'job-runner-batch', 'job-runner-batch-ingest',
  'job-runner-citation-measurability', 'job-runner-claude-tool-choice',
  'job-runner-competitor-alias-edits', 'job-runner-competitor-aliases', 'job-runner-concurrency',
  'job-runner-finalize', 'job-runner-measurement-plan', 'job-runner-measurement-v2', 'job-runner-muse',
  'job-runner-openrouter', 'job-runner-owned-domains', 'job-runner-planless-identity',
  'job-runner-planned-answers', 'job-runner-record-slot', 'job-runner-retrieval-contract',
  'job-runner-runtime-controls', 'job-runner-scoped-queries', 'job-runner-served-model',
  'job-runner-shared-provider-gate', 'job-runner-simple-definition', 'job-runner-skipped-providers',
  'journeys-commands', 'legacy-session-access', 'location-commands', 'mcp-gateway-contract',
  'mcp-gateway-protocols', 'mcp-http-modern', 'mcp-http-oauth', 'mcp-http-transport', 'mcp-logs-compat',
  'mcp-oauth-grant-revocation', 'mcp-registry', 'mcp-research-access', 'mcp-stdio', 'muse-wiring',
  'named-accounts-server', 'notes-cli', 'notify-update-cli', 'operational-logging', 'operations-server-smoke',
  'p0-hardening', 'plan-competitors', 'project-delete-provider-batches', 'provider-batch-config',
  'provider-batch-poller', 'provider-model-catalog', 'query', 'research-recovery', 'research-runner',
  'run-cancel-command', 'run-fill', 'run-identity-repair', 'run-usage-telemetry',
  'scheduled-batch-sweep', 'scheduled-sync-server', 'scheduler', 'scheduler-basket-mint',
  'scheduler-batch-dispatch', 'scheduler-cas', 'scheduler-measurement-plan',
  'scheduler-provider-account-guard', 'scheduler-recurrence', 'scheduler-rollback',
  'scheduler-slot-telemetry', 'scheduler-startup-server', 'scheduler-unrunnable-cron',
  'sentiment-openrouter', 'sentiment-worker', 'server-agent-disabled', 'server-config-persistence',
  'server-config-refusals', 'server-dashboard-document', 'server-embed', 'server-host-validation',
  'server-install-state', 'server-listen-lifecycle', 'server-not-found-machine-paths',
  'server-provider-connection-test', 'server-provider-reload', 'server-provider-reload-batches',
  'server-provider-settings', 'session-local-access', 'session-setup-authority', 'session-setup-loopback',
  'session-setup-other-access', 'session-setup-token', 'site-audit-recovery',
  'site-audit-recovery-telemetry', 'sync-claim-server', 'sync-outcome', 'sync-outcome-server',
  'telemetry-disabled-server', 'topics-cli', 'traffic-commands', 'update-check', 'wordpress-commands',
])

// No shared runtime state, e.g. a local HTTP stub named createServer.
const statelessSuites = new Set([
  'agent-request-headers', 'cli-connection-telemetry', 'client-measurement-v2',
  'competitor-older-server-cli', 'daemon', 'discover-older-server-cli', 'discoverability',
  'health-webhook-delivery',
  'job-runner-competitors', 'mcp-server-instructions', 'mcp-telemetry-compat',
  'provider-failure-breaker', 'provider-healthcheck-abort', 'provider-location-capability',
  'provider-model-discovery', 'provider-registration', 'provider-settings-cli-output',
  'research-limit-cli-error', 'run-telemetry', 'sentiment-clients', 'sentiment-config', 'sentiment-mcp',
  'sentiment-mcp-compat', 'server-shutdown', 'sitemap-parser', 'stored-only-entrypoint',
  'telemetry-environment', 'traffic-telemetry', 'ui-telemetry-gate', 'usage-telemetry',
])

// Import-time substitutions and telemetry's process-lifetime identities
// need fresh modules. VM forks reuse the process, not the test's globals.
// Keep execute-site-audit in a real fork: a native DOMException is not an
// instance of the VM's Error, which changes the persisted cancellation.
const sandboxSuites = new Set([
  'agent-ask-cli', 'agent-cli-contract', 'agent-managed-sweeps-server', 'agent-provider-retired',
  'answer-service-workflows', 'cli-telemetry', 'daemon-start',
  'demo-read-only', 'gsc-sync-health-headline', 'gsc-sync-outcome',
  'init-telemetry-notice', 'install-state-telemetry', 'outcome-telemetry', 'research-batch-commands',
  'scheduler-spread', 'sentiment-notifications', 'serve-env', 'serve-handoff', 'server-crash-telemetry',
  'server-webhook-loopback', 'site-audit-dead-link-partition', 'site-audit-edge-budget-route',
  'site-audit-owned-sites', 'snapshot-service', 'system-jsonl-degrade', 'telemetry',
  'telemetry-disabled', 'telemetry-target', 'traffic-reclassify-fingerprint', 'ui-telemetry-forwarding',
  'webhook-delivery-telemetry',
])

const runtime: string[] = []
const sandbox: string[] = []
const isolated = isolatedTests(root, (file, source, mocks) => {
  const name = file.replace(/\.test\.tsx?$/, '')
  if (sandboxSuites.has(name)) {
    sandbox.push(`test/${file}`)
    return false
  }
  if (mocks || /\bsetTelemetrySource\b/.test(source)
    || /process\.env\s*=(?!=)/.test(source)
    || /process\.(?:on|once|removeListener|argv)\b/.test(source)) return true
  if (runtimeSuites.has(name)) {
    runtime.push(`test/${file}`)
    return false
  }
  if (/registerAeroFaux|discovery-native-fixture|mcp-gateway-fixture/.test(source)) return true
  if (/definePropert(?:y|ies)\(process|process\.chdir\b/.test(source)) {
    // These suites restore the exact property descriptor or original cwd.
    return !['cli-default-format', 'cli-end-of-options', 'cli-fields', 'cli-fields-list', 'snapshot-command', 'support-command'].includes(name)
  }
  if (/\b(?:JobRunner|ProviderRegistry|startServer|sharedRateGate)\b|provider-execution-gate/.test(source)) return true
  if (statelessSuites.has(name) && !source.includes('/src/server.js')) return false
  return /^(?:job-runner|provider|scheduler|daemon|update-check|bing-job|gsc-inspect|inspect-rate|sentiment|agent-session)|telemetry|server/.test(file)
    || /\bcreateServer\b/.test(source)
}, { isolateModuleMocks: false })

export default defineConfig({
  root,
  test: {
    name: 'canonry',
    ...aggregateDefaults,
    projects: [
      { test: { name: 'shared', include: testFiles, exclude: [...configDefaults.exclude, ...isolated, ...runtime, ...sandbox], isolate: false } },
      {
        test: {
          name: 'runtime',
          include: runtime,
          isolate: false,
          setupFiles: [path.join(root, 'test/helpers/runtime-worker.ts')],
          sequence: { setupFiles: 'list' },
        },
      },
      { test: { name: 'sandbox', include: sandbox, pool: vmPool } },
      ...(isolated.length ? [{ test: { name: 'isolated', include: isolated } }] : []),
    ],
  },
})
