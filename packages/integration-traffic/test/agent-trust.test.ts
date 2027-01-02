import crypto from 'node:crypto'
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import {
  TrafficEventConfidences,
  TrafficEvidenceKinds,
  TrafficSourceTypes,
  type NormalizedTrafficRequest,
  type TrafficVerificationManifest,
} from '@canonry/canonry-contracts'
import {
  assessAgentTrust,
  buildTrafficProbeReport,
  classifyAiUserFetch,
  extractAgentJourneyRequests,
  isScannerPath,
} from '../src/index.js'
import chatgptUserRanges from '../src/ip-ranges/chatgpt-user.json' with { type: 'json' }
import { firstPublishedIp } from './fixtures/vendored-ranges.js'

// Real user agents: OpenAI's published full string, a variant seen in logs
// that never verifies, and Claude-User (no published string).
const CHATGPT_UA = 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; ChatGPT-User/1.0; +https://openai.com/bot'
const CHATGPT_ODD_UA = 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; ChatGPT-User/1.0; +https://openai.com/bot)'
const CLAUDE_UA = 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Claude-User/1.0; +claude-user@anthropic.com)'
const DAY_MS = 86_400_000

// Derived from the bundled list so a range refresh cannot break these tests.
const LIST_PUBLISHED_AT = Date.parse(chatgptUserRanges.creationTime)
const VERIFIED_IP = firstPublishedIp(chatgptUserRanges, 4)
// RFC 5737 documentation space: no publisher can list it.
const OUTSIDE_IP = '203.0.113.9'
const at = (offsetMs: number) => new Date(LIST_PUBLISHED_AT + offsetMs).toISOString()

function request(overrides: Partial<NormalizedTrafficRequest>): NormalizedTrafficRequest {
  return {
    sourceType: TrafficSourceTypes.cloudflare,
    evidenceKind: TrafficEvidenceKinds['raw-request'],
    confidence: TrafficEventConfidences.observed,
    eventId: overrides.eventId ?? crypto.randomUUID(),
    observedAt: overrides.observedAt ?? at(DAY_MS),
    method: 'GET',
    requestUrl: null,
    host: 'example.com',
    path: overrides.path ?? '/pricing',
    queryString: null,
    status: overrides.status ?? 200,
    userAgent: overrides.userAgent ?? CHATGPT_UA,
    remoteIp: overrides.remoteIp === undefined ? OUTSIDE_IP : overrides.remoteIp,
    referer: null,
    latencyMs: null,
    requestSizeBytes: null,
    responseSizeBytes: null,
    providerResource: { type: 'cloudflare_worker', labels: {} },
    providerLabels: {},
  }
}

const MANIFEST: TrafficVerificationManifest = { id: 'm', source: 'https://example.test/list.json', version: '2026-09-04T00:00:00Z' }
const documentedRule = { documentedUserAgents: [/^Exact-Agent\/1\.0$/] }
describe('isScannerPath', () => {
  const probes = [
    '/.env', '/.env.config', '/config/env/aws_credentials.env',
    '/.git/config', '/.bash_history',
    '/api/uploads/%2e%2e%2f%2e%2e%2freport.csv', '/api/orders/..%2fadmin/config.json', '/images../logo.png',
    '/static/%252e%252e/etc/passwd', '/../etc/passwd',
    '/wp-login.php', '/xmlrpc.php', '/blog/wp-config.php.bak', '/phpmyadmin/index.php',
    '/vendor/phpunit/phpunit/src/Util/PHP/eval-stdin.php', '/.ENV?debug=1',
    // Credential and config files, as scanners claiming AI agents ask for them.
    '/firebase-credentials.json', '/gcp-service.json', '/service-account.json', '/serviceAccountKey.json',
    '/client_secret.json', '/secrets.yml', '/config/production.json', '/keys/service-account.json',
    '/config/gcp-credentials.json', '/ssl/server.key', '/key.pem', '/id_rsa', '/terraform.tfstate', '/backup.sql',
    '/docker-compose.yml', '/project-firebase-adminsdk-ab12c-0123456789.json',
    // Hidden files and folders, system paths and debug consoles.
    '/.netlify/state.json', '/api/proc/self/environ',
    '/var/run/secrets/kubernetes.io/serviceaccount/token', '/@fs/etc/passwd', '/_profiler/open', '/elmah.axd',
    '/userfiles', '/userfiles/x',
    '/config/appsettings.json', '/config/env.json', '/secrets/env.js',
    '/.auth/.env', '/.auth/me/../../.git/config', '/.netlify/identity/../state.json',
    '/.auth/id_rsa', '/.auth/credentials.json', '/.auth/web.config', '/.auth/admin',
    '/.auth/login', '/.auth/login/aad/token.json', '/.auth/login/id_rsa', '/.auth/purge/backup.sql',
    '/.netlify/git/github/contents/credentials.json',
  ]
  const publicPaths = [
    '/', '/products/actuator', '/.well-known/ai-plugin.json',
    '/blog/environment-tips', '/env', '/robots.txt', '/assets/app.envelope.js',
    '/docs/v1.2/guide', '/search?q=..%2f', '/cgi-bin/booking.cgi',
    // Real pages and the JSON agents fetch from stores, whatever their names say.
    '/products.json', '/products/service-tank-black.json',
    '/products/top-secret.json', '/products/key.json', '/credentials', '/trade-secrets',
    '/config', '/.netlify/functions/contact', '/.netlify/images', '/userfiles/files/menu.pdf',
  ]
  // Browser pages fetch settings, Azure sign-in, Netlify Identity and Git Gateway.
  const browserOnly = [
    '/appsettings.json', '/appsettings.Production.json', '/env.js', '/env.json',
    '/.auth/me', '/.auth/refresh', '/.auth/login/github', '/.auth/login/aad/callback', '/.auth/logout',
    '/.auth/logout/complete', '/.auth/purge/aad', '/.netlify/identity/user', '/.netlify/git/github/contents/content/posts',
  ]

  it('exempts only browser app paths when the agent is a browser', () => {
    const paths = [...probes, ...publicPaths, ...browserOnly]
    expect(paths.filter(path => isScannerPath(path))).toEqual([...probes, ...browserOnly])
    expect(paths.filter(path => isScannerPath(path, { browser: true }))).toEqual(probes)
  })

  it('ignores case and scanner-like query values in both modes', () => {
    fc.assert(fc.property(fc.constantFrom(...probes, ...publicPaths, ...browserOnly), fc.boolean(), (path, browser) => {
      const decorated = path.split('?')[0]!.toUpperCase() + '?next=/.env'
      expect(isScannerPath(decorated, { browser })).toBe(probes.includes(path) || (!browser && browserOnly.includes(path)))
    }), { seed: 1517, numRuns: 24 })
  })
})

describe('assessAgentTrust', () => {
  it('gives verified IPs precedence and distinguishes unchecked from rejected addresses', () => {
    // Columns are a documented user agent, an unusual one and two undocumented forms.
    const agents = [
      { rule: documentedRule, userAgent: 'Exact-Agent/1.0', before: [], after: ['documented-user-agent'] },
      { rule: documentedRule, userAgent: ' Exact-Agent/1.0 (copy)', before: ['unusual-user-agent'], after: [] },
      { rule: {}, userAgent: 'Anything/1.0', before: [], after: [] },
      { rule: { documentedUserAgents: [] }, userAgent: 'Anything/1.0', before: [], after: [] },
    ]
    const unchecked = ['likely_real', 'likely_fake', 'unknown', 'unknown']
    for (const [reason, verified, manifest, listPublished, ordinary, probe] of [
      ['ip-in-published-list', true, MANIFEST, true, ['verified', 'verified', 'verified', 'verified'], 'verified'],
      ['ip-outside-published-list', false, MANIFEST, true, ['unknown', 'likely_fake', 'unknown', 'unknown'], 'likely_fake'],
      ['no-ip', false, null, true, unchecked, 'likely_fake'],
      ['no-published-list', false, null, false, unchecked, 'likely_fake'],
    ] as const) {
      for (const [index, { rule, userAgent, before, after }] of agents.entries()) {
        const input = { rule, userAgent, verification: { verified, manifest }, listPublished }
        const reasons = [...before, reason, ...after]
        expect(assessAgentTrust({ ...input, path: '/pricing' })).toEqual({ trust: ordinary[index], trustReasons: reasons })
        expect(assessAgentTrust({ ...input, path: '/.git/HEAD' })).toEqual({ trust: probe, trustReasons: ['scanner-path', ...reasons] })
      }
    }
  })
})

describe('classifyAiUserFetch trust', () => {
  it('keeps an IP miss unknown regardless of the publication date', () => {
    // An IP miss reads the same whatever the list's date.
    for (const observedAt of [at(DAY_MS), at(90 * DAY_MS), at(-400 * DAY_MS)]) {
      expect(classifyAiUserFetch(request({ observedAt }))).toMatchObject({ trust: 'unknown', trustReasons: ['ip-outside-published-list', 'documented-user-agent'] })
    }
  })
})

describe('per-request trust', () => {
  it('judges each request alone; its client\'s probes mark it through bursts', () => {
    const probe = request({ eventId: 'probe', path: '/.env', userAgent: CLAUDE_UA })
    const sibling = request({ eventId: 'sibling', path: '/', userAgent: CLAUDE_UA })
    expect(classifyAiUserFetch(probe)).toMatchObject({ trust: 'likely_fake', trustReasons: ['scanner-path', 'ip-outside-published-list'] })
    expect(classifyAiUserFetch(sibling)).toMatchObject({ trust: 'unknown', trustReasons: ['ip-outside-published-list'] })
    // In one batch, the probe's client (same IP) makes the sibling likely fake too.
    expect(extractAgentJourneyRequests([sibling]).map(row => row.sourceEventId)).toEqual(['sibling'])
    expect(extractAgentJourneyRequests([probe, sibling])).toEqual([])
    const report = buildTrafficProbeReport([probe, sibling])
    expect(report.totals).toMatchObject({ aiUserFetchHits: 0, aiUserFetchLikelyFakeHits: 2 })
    expect(report.aiUserFetchLikelyFakeHourly.map(bucket => [bucket.reason, bucket.hits])).toEqual([['scanner-burst', 1], ['scanner-path', 1]])
    expect(report.samples.find(sample => sample.eventId === 'sibling')?.aiUserFetch).toMatchObject({ trust: 'likely_fake', trustReasons: ['scanner-burst', 'ip-outside-published-list'] })
    // A caller that found bursts across batches passes them in.
    expect(buildTrafficProbeReport([sibling], { scannerBurstEventIds: new Set(['sibling']) }).totals).toMatchObject({ aiUserFetchHits: 0, aiUserFetchLikelyFakeHits: 1 })
    expect(extractAgentJourneyRequests([probe, sibling], { scannerBurstEventIds: new Set() }).map(row => row.sourceEventId)).toEqual(['sibling'])
  })

  it('keeps a verified client verified on any path and skips self-traffic', () => {
    expect(classifyAiUserFetch(request({ remoteIp: VERIFIED_IP, path: '/.env' }))?.trust).toBe('verified')
    expect(extractAgentJourneyRequests([request({ eventId: 'self', userAgent: `AINYC-AEO-Audit/1.0 ${CHATGPT_UA}` })])).toEqual([])
  })
})

describe('rollup and journey capture split', () => {
  const batch = [
    request({ eventId: 'verified', remoteIp: VERIFIED_IP, path: '/pricing' }),
    request({ eventId: 'real', remoteIp: null, path: '/pricing' }),
    request({ eventId: 'unknown', remoteIp: null, userAgent: CLAUDE_UA, path: '/pricing' }),
    request({ eventId: 'probe', remoteIp: null, path: '/.env', status: 404 }),
    request({ eventId: 'odd', remoteIp: null, userAgent: CHATGPT_ODD_UA, path: '/pricing' }),
    request({ eventId: 'ip-miss', path: '/pricing' }),
    request({ eventId: 'browser', userAgent: 'Mozilla/5.0 (Macintosh)', remoteIp: null }),
  ]

  it('keeps likely fake requests out of AI user fetch hits and counts them by first reason', () => {
    const report = buildTrafficProbeReport(batch)
    // Six agent requests: four counted as AI user fetches (the IP miss among
    // them), two likely fake.
    expect(report.totals.aiUserFetchHits).toBe(4)
    expect(report.totals.aiUserFetchLikelyFakeHits).toBe(2)
    expect(report.totals.unknownHits).toBe(1)
    expect(report.aiUserFetchEventsHourly.reduce((sum, bucket) => sum + bucket.hits, 0)).toBe(4)
    const hour = report.aiUserFetchEventsHourly[0]!.tsHour
    expect(report.aiUserFetchLikelyFakeHourly).toEqual([
      { tsHour: hour, botId: 'openai-chatgpt-user', operator: 'OpenAI', reason: 'scanner-path', hits: 1 },
      { tsHour: hour, botId: 'openai-chatgpt-user', operator: 'OpenAI', reason: 'unusual-user-agent', hits: 1 },
    ])
    expect(report.topAiUserFetchPaths).toEqual([{ pathNormalized: '/pricing', hits: 4 }])
    // Samples keep the evidence even when the hit is excluded.
    expect(report.samples.find(sample => sample.eventId === 'verified')?.aiUserFetch).toMatchObject({
      botId: 'openai-chatgpt-user', verificationStatus: 'verified', trust: 'verified',
      trustReasons: ['ip-in-published-list', 'documented-user-agent'],
    })
    expect(report.samples.find(sample => sample.eventId === 'odd')?.aiUserFetch).toMatchObject({
      trust: 'likely_fake', trustReasons: ['unusual-user-agent', 'no-ip'],
    })
    expect(report.samples.find(sample => sample.eventId === 'probe')?.aiUserFetch).toMatchObject({ trust: 'likely_fake', trustReasons: ['scanner-path', 'no-ip', 'documented-user-agent'] })
  })

  it('stores only non-fake agent requests for journeys, with their trust', () => {
    const rows = extractAgentJourneyRequests(batch)
    expect(rows.map(row => [row.sourceEventId, row.trust, row.trustReasons])).toEqual([
      ['verified', 'verified', ['ip-in-published-list', 'documented-user-agent']],
      ['real', 'likely_real', ['no-ip', 'documented-user-agent']],
      ['unknown', 'unknown', ['no-ip']],
      ['ip-miss', 'unknown', ['ip-outside-published-list', 'documented-user-agent']],
    ])
  })
})
