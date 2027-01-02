import fc from 'fast-check'
import {
  TrafficEventConfidences,
  TrafficEvidenceKinds,
  TrafficSourceTypes,
  type NormalizedTrafficRequest,
} from '@canonry/canonry-contracts'
import { describe, expect, it, vi } from 'vitest'
import anthropicRaw from '../src/ip-ranges/anthropic.json' with { type: 'json' }
import chatgptConnectorsRaw from '../src/ip-ranges/chatgpt-connectors.json' with { type: 'json' }
import claudeAgentRaw from '../src/ip-ranges/claude-agent.json' with { type: 'json' }
import googleUserAgentsRaw from '../src/ip-ranges/google-user-triggered-agents.json' with { type: 'json' }
import googlebotRaw from '../src/ip-ranges/googlebot.json' with { type: 'json' }
import {
  buildTrafficProbeReport,
  classifyAiReferral,
  classifyAiUserFetch,
  classifyCrawler,
  DEFAULT_AI_CRAWLER_RULES,
  DEFAULT_AI_CRAWLER_USER_AGENT_SUBSTRINGS,
  extractAgentJourneyRequests,
  extractJourneyRequests,
  findAiReferralFollowOns,
  normalizeTrafficPathPattern,
  trafficPagePath,
  WEB_BOT_AUTH_AGENTS,
} from '../src/index.js'
import { ruleTokens } from './fixtures/rule-tokens.js'
import { firstPublishedIp, vendoredManifest } from './fixtures/vendored-ranges.js'

// Addresses and manifest identities come from the vendored snapshots, so the
// weekly range refresh cannot break these tests (see fixtures/vendored-ranges.ts).
const ANTHROPIC_MANIFEST = vendoredManifest(anthropicRaw)
const ANTHROPIC_IP = firstPublishedIp(anthropicRaw, 4)
// Anthropic's published example user agent for its hosted browsers:
// https://support.claude.com/en/articles/18234133-how-do-anthropic-hosted-browsers-identify-themselves-when-they-browse-the-web-on-a-user-s-behalf
const CLAUDE_AGENT_UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko; compatible; Claude-Agent/1.0) Chrome/154.0.0.0 Safari/537.36'
// Browsers seen arriving from ChatGPT answers.
const IPHONE_SAFARI = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.6.1 Mobile/15E148 Safari/604.1'
const WINDOWS_EDGE = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/155.0.0.0 Safari/537.36 Edg/155.0.0.0'

function event(overrides: Partial<NormalizedTrafficRequest>): NormalizedTrafficRequest {
  return {
    sourceType: TrafficSourceTypes['cloud-run'],
    evidenceKind: TrafficEvidenceKinds['raw-request'],
    confidence: TrafficEventConfidences.observed,
    eventId: overrides.eventId ?? crypto.randomUUID(),
    observedAt: overrides.observedAt ?? '2026-05-01T12:30:00.000Z',
    method: overrides.method ?? 'GET',
    requestUrl: overrides.requestUrl ?? 'https://example.com/',
    host: overrides.host ?? 'example.com',
    path: overrides.path ?? '/',
    queryString: overrides.queryString ?? null,
    status: overrides.status ?? 200,
    userAgent: overrides.userAgent ?? 'Mozilla/5.0',
    remoteIp: overrides.remoteIp ?? '203.0.113.10',
    referer: overrides.referer ?? null,
    latencyMs: overrides.latencyMs ?? null,
    requestSizeBytes: overrides.requestSizeBytes ?? null,
    responseSizeBytes: overrides.responseSizeBytes ?? null,
    providerResource: overrides.providerResource ?? { type: 'cloud_run_revision', labels: {} },
    providerLabels: overrides.providerLabels ?? {},
  }
}

describe('traffic analysis', () => {
  it('keeps OpenAI search, ads validation, and per-user fetches disjoint', () => {
    expect(classifyCrawler(event({ userAgent: 'Mozilla/5.0 OAI-SearchBot/1.0' }))).toMatchObject({
      botId: 'openai-searchbot',
      product: 'OAI-SearchBot',
    })
    expect(classifyCrawler(event({ userAgent: 'Mozilla/5.0 OAI-AdsBot/1.0' }))).toMatchObject({
      botId: 'openai-adsbot',
      product: 'OAI-AdsBot',
      purpose: 'ad-validation',
    })
    expect(classifyAiUserFetch(event({ userAgent: 'Mozilla/5.0 OAI-AdsBot/1.0' }))).toBeNull()
  })

  it('classifies observed ChatGPT integration traffic as a user fetch', () => {
    const connector = event({
      userAgent: 'openai-mcp/1.0.0',
      remoteIp: firstPublishedIp(chatgptConnectorsRaw, 4),
    })
    expect(classifyAiUserFetch(connector)).toMatchObject({
      botId: 'openai-chatgpt-connector',
      product: 'ChatGPT Integrations',
      verificationStatus: 'verified',
    })
    expect(classifyCrawler(connector)).toBeNull()

    expect(classifyAiUserFetch(event({
      userAgent: connector.userAgent,
      remoteIp: '203.0.113.10',
    }))).toMatchObject({
      botId: 'openai-chatgpt-connector',
      verificationStatus: 'claimed_unverified',
    })
    // ChatGPT's cloud browser uses a generic browser UA. Its separate Web Bot
    // Auth signatures require cryptographic verification, not an IP shortcut.
    expect(classifyAiUserFetch(event({
      userAgent: 'Mozilla/5.0 Chrome/138.0.0.0 Safari/537.36',
    }))).toBeNull()
  })

  it('does not classify robots-only data-use tokens as HTTP user agents', () => {
    for (const userAgent of ['Google-Extended', 'Applebot-Extended']) {
      const evt = event({ userAgent })
      expect(classifyCrawler(evt)).toBeNull()
      expect(classifyAiUserFetch(evt)).toBeNull()
    }
  })

  it('reaches every rule by its published user-agent token or a distinct registered signer', () => {
    // These tokens drive the Cloudflare edge filter and the documented WordPress
    // page-cache bypass list. A signature-only agent has no token to publish.
    const reached = new Set<string>()
    for (const token of DEFAULT_AI_CRAWLER_USER_AGENT_SUBSTRINGS) {
      const evt = event({ userAgent: `Mozilla/5.0 (compatible; ${token.replace(/\/$/, '')}/1.0)` })
      const match = classifyCrawler(evt) ?? classifyAiUserFetch(evt)
      expect(match, token).not.toBeNull()
      reached.add(match!.botId)
    }
    const withTokens = DEFAULT_AI_CRAWLER_RULES.filter(rule => rule.userAgentPatterns.length > 0)
    expect([...reached].sort()).toEqual(withTokens.map(rule => rule.id).sort())
    for (const agent of WEB_BOT_AUTH_AGENTS) {
      const evt = { ...event({ userAgent: WINDOWS_EDGE }), sourceType: TrafficSourceTypes.cloudflare, webBotAuth: { agent, keyId: 'A'.repeat(43) } }
      const matches = [classifyCrawler(evt), classifyAiUserFetch(evt)].filter(match => match !== null)
      expect(matches.map(match => match.botId), agent).toEqual(DEFAULT_AI_CRAWLER_RULES.filter(rule => rule.signatureAgent === agent).map(rule => rule.id))
      reached.add(matches[0]!.botId)
    }
    expect([...reached].sort()).toEqual(DEFAULT_AI_CRAWLER_RULES.map((rule) => rule.id).sort())
  })

  it('promotes to `verified` when the source IP is in the operator\'s published range', () => {
    // An address in a prefix published in `src/ip-ranges/googlebot.json`.
    // UA match + IP match should upgrade `claimed_unverified` → `verified`.
    expect(classifyCrawler(event({
      userAgent: 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
      remoteIp: firstPublishedIp(googlebotRaw, 4),
    }))).toMatchObject({
      botId: 'googlebot',
      verificationStatus: 'verified',
    })
  })

  it('stays `claimed_unverified` when the source IP is outside the operator\'s range', () => {
    // UA claims Googlebot but the IP is private RFC1918 space — almost
    // certainly a spoofer (or a local test). The dashboard's separate
    // `verified` vs `claimed_unverified` buckets surface this.
    expect(classifyCrawler(event({
      userAgent: 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
      remoteIp: '10.0.0.1',
    }))).toMatchObject({
      botId: 'googlebot',
      verificationStatus: 'claimed_unverified',
    })
  })

  it('rejects an address outside Anthropic\'s manifest while retaining manifest provenance', () => {
    // The manifest was consulted and did not list the address, so the hit stays
    // unverified but records which snapshot rejected it. Which historical
    // Anthropic ranges count is covered in ip-verify.test.ts.
    expect(classifyCrawler(event({
      userAgent: 'Mozilla/5.0 (compatible; ClaudeBot/1.0; +claudebot@anthropic.com)',
      remoteIp: '192.0.2.1',
    }))).toMatchObject({
      botId: 'anthropic-claudebot',
      verificationStatus: 'claimed_unverified',
      verificationManifest: ANTHROPIC_MANIFEST,
    })
  })

  it('stays `claimed_unverified` for operators without published IP ranges (e.g. Meta)', () => {
    // Meta doesn't publish a ranges file. Every meta-externalagent hit
    // is unverified regardless of source IP. Correct behavior: we have
    // no data to check against, so we don't claim verification.
    expect(classifyCrawler(event({
      userAgent: 'meta-externalagent/1.1 (+https://developers.facebook.com/docs/sharing/webmasters/crawler)',
      remoteIp: '52.5.1.1',
    }))).toMatchObject({
      botId: 'meta-externalagent',
      verificationStatus: 'claimed_unverified',
      verificationManifest: null,
    })
  })

  it('classifies the LLM crawlers added 2026-05-18 after live-traffic miss', () => {
    // Regression coverage for the canonry.ai/canonry-landing flat-chart
    // incident. Each of these UAs hit the site between 5/16 and 5/18 but
    // landed in the `unknown` bucket because the rule list hadn't been
    // updated. The chart correctly reported 0 crawler hits — that was the
    // problem.
    //
    // For each case, the assertion is "classifier returned a result"
    // (toBeTruthy on a `ClassifiedCrawler | null`) plus the expected
    // operator. botId is asserted where the spelling is stable.

    // Anthropic Claude-SearchBot indexes for Claude's web search: a search
    // crawler, not ClaudeBot training.
    expect(classifyCrawler(event({
      userAgent: 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Claude-SearchBot/1.0; +searchbot@anthropic.com)',
    }))).toMatchObject({
      botId: 'claude-searchbot',
      operator: 'Anthropic',
      product: 'Claude-SearchBot',
      purpose: 'search',
    })

    // Mistral's general crawler — disjoint from MistralAI-User (per-user
    // fetch) which routes through classifyAiUserFetch.
    expect(classifyCrawler(event({
      userAgent: 'Mozilla/5.0 (compatible; MistralBot/1.0; +https://mistral.ai)',
    }))).toMatchObject({
      botId: 'mistral-bot',
      operator: 'Mistral AI',
    })

    // DeepSeek wasn't in the list at all.
    expect(classifyCrawler(event({
      userAgent: 'Mozilla/5.0 (compatible; DeepSeekBot/1.0; +https://www.deepseek.com/bot)',
    }))).toMatchObject({
      botId: 'deepseek',
      operator: 'DeepSeek',
    })

    // Apple's general crawler (rule was Applebot-Extended only).
    expect(classifyCrawler(event({
      userAgent: 'Mozilla/5.0 (compatible; Applebot/0.1; +http://www.apple.com/go/applebot)',
    }))).toMatchObject({
      botId: 'applebot',
      operator: 'Apple',
    })

    expect(classifyCrawler(event({
      userAgent: 'Mozilla/5.0 (compatible; ShapBot/0.1.0; +https://parallel.ai/bot)',
    }))).toMatchObject({
      botId: 'parallel-shapbot',
      operator: 'Parallel',
    })

    expect(classifyCrawler(event({ userAgent: 'MistralAI-Index/1.0' }))).toMatchObject({
      botId: 'mistral-ai-index',
      operator: 'Mistral AI',
    })
    expect(classifyCrawler(event({ userAgent: 'MistralAI-Training/1.0' }))).toMatchObject({
      botId: 'mistral-ai-training',
      operator: 'Mistral AI',
    })

    expect(classifyCrawler(event({ userAgent: 'Google-CloudVertexBot' }))).toMatchObject({
      botId: 'google-cloudvertexbot',
      operator: 'Google',
    })
  })

  it('keeps Grok Bot browser visits separate from xAI crawler claims and human referrals', () => {
    const agent = 'https://cursorusercontent.com'
    const keyId = 'A'.repeat(43)
    const page = {
      ...event({ eventId: 'page', userAgent: WINDOWS_EDGE, path: '/product', referer: 'https://grok.com/' }),
      sourceType: TrafficSourceTypes.cloudflare,
      webBotAuth: { agent, keyId },
    }
    const visits = [
      event({ userAgent: 'Mozilla/5.0 (compatible; xAI-Bot/1.0; +https://x.ai/bots/)' }),
      event({ userAgent: 'Mozilla/5.0 (compatible; Grok-Bot/1.0; +https://x.ai)' }),
      page,
      { ...page, eventId: 'asset', path: '/main.js', userAgent: 'AINYC-AEO-Audit/1.0' },
      { ...page, eventId: 'post', path: '/cart', method: 'POST', userAgent: 'GrokBot/1.0' },
      { ...page, eventId: 'failed', path: '/api/items', userAgent: null, status: 403 },
      { ...page, eventId: 'other-source', sourceType: TrafficSourceTypes.vercel },
      { ...page, eventId: 'unknown', webBotAuth: { agent: agent + '.example', keyId } },
      { ...page, eventId: 'generic', webBotAuth: undefined, providerLabels: { verifiedBot: 'true', signatureAgent: agent } },
    ]
    const report = buildTrafficProbeReport(visits)
    expect(report.totals).toMatchObject({
      crawlerHits: 2, aiUserFetchHits: 1, aiUserFetchBrowserNonPageHits: 3, aiReferralHits: 3, unknownHits: 0,
    })
    expect(report.crawlerEventsHourly).toMatchObject([{ botId: 'xai-grok-bot', operator: 'xAI', verificationStatus: 'claimed_unverified', hits: 2 }])
    const verificationManifest = { id: `web-bot-auth:${agent}:${keyId}`, source: agent, version: keyId }
    expect(report.aiUserFetchEventsHourly).toMatchObject([{
      botId: 'xai-grok-browser', operator: 'xAI', product: 'Grok Bot', pathNormalized: '/product', verificationStatus: 'verified', verificationManifest,
    }])
    const journey = extractAgentJourneyRequests(visits)
    expect(journey.map(row => [row.sourceEventId, row.agentId, row.trust, row.trustReasons])).toEqual([
      ['page', 'xai-grok-browser', 'verified', ['web-bot-auth']],
      ['post', 'xai-grok-browser', 'verified', ['web-bot-auth']],
      ['failed', 'xai-grok-browser', 'verified', ['web-bot-auth']],
    ])
    expect(journey[2]).toMatchObject({ userAgent: '', status: 403, verificationManifest })
    expect(extractJourneyRequests(visits).map(row => row.eventId)).toEqual(['other-source', 'unknown', 'generic'])
  })

  it('keeps YouBot verification separate across key rotation and unsigned hits', () => {
    const agent = 'https://you.com'
    const keyId = 'A'.repeat(43)
    const next = 'B'.repeat(42) + 'A'
    const claimed = { ...event({ userAgent: 'Mozilla/5.0 (compatible; YouBot/1.0; +https://you.com/youbot)' }), sourceType: TrafficSourceTypes.cloudflare }
    const report = buildTrafficProbeReport([
      claimed,
      { ...claimed, eventId: 'first', webBotAuth: { agent, keyId } },
      { ...claimed, eventId: 'next', webBotAuth: { agent, keyId: next } },
    ])
    expect(report.crawlerEventsHourly).toHaveLength(3)
    expect(report.crawlerEventsHourly).toEqual(expect.arrayContaining([
      expect.objectContaining({ botId: 'you-youbot', operator: 'You.com', verificationStatus: 'claimed_unverified', verificationManifest: null, hits: 1 }),
      ...[keyId, next].map(version => expect.objectContaining({
        botId: 'you-youbot', verificationStatus: 'verified', hits: 1,
        verificationManifest: { id: `web-bot-auth:${agent}:${version}`, source: agent, version },
      })),
    ]))
  })

  it('prefers verified ExaSearchBot identity even when a UA claims a hosted browser', () => {
    const claimed = event({ userAgent: 'Mozilla/5.0 (compatible; ExaSearchBot/1.0; +https://crawler.exa.ai/)' })
    const exa = { botId: 'exa-searchbot', operator: 'Exa', purpose: 'search' }
    expect(classifyCrawler(claimed)).toMatchObject({ ...exa, verificationStatus: 'claimed_unverified', verificationManifest: null })
    const signed = {
      ...claimed, userAgent: CLAUDE_AGENT_UA, sourceType: TrafficSourceTypes.cloudflare,
      webBotAuth: { agent: 'https://crawler.exa.ai', keyId: 'A'.repeat(43) },
    }
    expect(classifyCrawler(signed)).toMatchObject({ ...exa, verificationStatus: 'verified' })
    expect(classifyAiUserFetch(signed)).toBeNull()
  })

  it('classifies Meta AI search indexing as a crawler and Meta AI user fetches as user fetches', () => {
    expect(classifyCrawler(event({
      userAgent: 'meta-webindexer/1.1 (+https://developers.facebook.com/docs/sharing/webmasters/crawler)',
    }))).toMatchObject({ botId: 'meta-webindexer', operator: 'Meta', purpose: 'search', verificationStatus: 'claimed_unverified' })

    const fetcher = event({ userAgent: 'meta-externalfetcher/1.1 (+https://developers.facebook.com/docs/sharing/webmasters/crawler)' })
    expect(classifyAiUserFetch(fetcher)).toMatchObject({ botId: 'meta-externalfetcher', operator: 'Meta' })
    expect(classifyCrawler(fetcher)).toBeNull()
  })

  it('classifies grok.com referer as an AI referral from Grok', () => {
    expect(classifyAiReferral(event({ referer: 'https://grok.com/chat/abc' }))).toMatchObject({
      product: 'Grok',
      operator: 'xAI',
      evidenceType: 'referer',
      sourceDomain: 'grok.com',
    })

    // utm_source=grok short token must also resolve to the rule (first
    // label of grok.com).
    expect(classifyAiReferral(event({
      referer: null,
      queryString: 'utm_source=grok',
    }))).toMatchObject({
      product: 'Grok',
      operator: 'xAI',
      evidenceType: 'utm',
    })
  })

  it('classifies classic search-engine crawlers (Google/Bing/DuckDuckGo/Yandex/Baidu/Amazon)', () => {
    // Tracked alongside LLM crawlers because SERP indexing is the
    // upstream that feeds AI answer engines (Bing → ChatGPT search,
    // Google → Gemini grounding). Operator wants the full machine-
    // traffic signal, not just the AI-training subset.

    expect(classifyCrawler(event({
      userAgent: 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
    }))).toMatchObject({ botId: 'googlebot', operator: 'Google' })

    // Googlebot-Smartphone variant — same prefix.
    expect(classifyCrawler(event({
      userAgent: 'Mozilla/5.0 (Linux; Android 6.0.1; Nexus 5X Build/MMB29P) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/W.X.Y.Z Mobile Safari/537.36 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
    }))).toMatchObject({ botId: 'googlebot', operator: 'Google' })

    expect(classifyCrawler(event({
      userAgent: 'Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)',
    }))).toMatchObject({ botId: 'bingbot', operator: 'Microsoft' })

    expect(classifyCrawler(event({
      userAgent: 'DuckDuckBot/1.1; (+http://duckduckgo.com/duckduckbot.html)',
    }))).toMatchObject({ botId: 'duckduckbot', operator: 'DuckDuckGo' })

    expect(classifyCrawler(event({
      userAgent: 'DuckAssistBot/1.2; (+https://duckduckgo.com/duckassistbot)',
    }))).toMatchObject({ botId: 'duckassistbot', operator: 'DuckDuckGo' })

    expect(classifyCrawler(event({
      userAgent: 'Mozilla/5.0 (compatible; YandexBot/3.0; +http://yandex.com/bots)',
    }))).toMatchObject({ botId: 'yandexbot', operator: 'Yandex' })

    expect(classifyCrawler(event({
      userAgent: 'Mozilla/5.0 (compatible; Baiduspider/2.0; +http://www.baidu.com/search/spider.html)',
    }))).toMatchObject({ botId: 'baiduspider', operator: 'Baidu' })

    expect(classifyCrawler(event({
      userAgent: 'Mozilla/5.0 (compatible; Amazonbot/0.1; +https://developer.amazon.com/support/amazonbot)',
    }))).toMatchObject({ botId: 'amazonbot', operator: 'Amazon' })

    expect(classifyCrawler(event({
      userAgent: 'Mozilla/5.0 (compatible; Amzn-SearchBot/0.1; +https://developer.amazon.com/amazonbot)',
    }))).toMatchObject({ botId: 'amzn-searchbot', operator: 'Amazon' })
  })

  it('classifies explicit AI referrals from referer and UTM evidence', () => {
    expect(classifyAiReferral(event({ referer: 'https://chatgpt.com/c/abc' }))).toMatchObject({
      product: 'ChatGPT',
      operator: 'OpenAI',
      evidenceType: 'referer',
      sourceDomain: 'chatgpt.com',
    })

    expect(classifyAiReferral(event({
      referer: null,
      queryString: 'utm_source=perplexity.ai&utm_medium=referral',
    }))).toMatchObject({
      product: 'Perplexity',
      operator: 'Perplexity',
      evidenceType: 'utm',
      sourceDomain: 'perplexity.ai',
    })
  })

  it('classifies AI referrals from utm_source carried in the referer URL (cache-bypass asset hits)', () => {
    // Edge-cached HTML hit doesn't reach origin; the JS chunk request does,
    // and its referer is the landing page URL with utm_source preserved.
    expect(classifyAiReferral(event({
      requestUrl: 'https://example.com/_next/static/chunks/app/page-abc.js',
      path: '/_next/static/chunks/app/page-abc.js',
      queryString: null,
      referer: 'https://example.com/blog/post?utm_source=chatgpt.com',
    }))).toMatchObject({
      product: 'ChatGPT',
      operator: 'OpenAI',
      evidenceType: 'referer-utm',
      sourceDomain: 'chatgpt.com',
    })

    // claude.ai via referer UTM, with extra query params, mixed case
    expect(classifyAiReferral(event({
      queryString: null,
      referer: 'https://example.com/landing?foo=bar&utm_source=Claude.ai&utm_medium=referral',
    }))).toMatchObject({
      product: 'Claude',
      operator: 'Anthropic',
      evidenceType: 'referer-utm',
      sourceDomain: 'claude.ai',
    })
  })

  it('prefers referer-host evidence over UTM when both are present', () => {
    // Direct citation click: chatgpt.com referer + utm_source on the request URL.
    // Should classify as 'referer' (most authoritative), not 'utm'.
    const result = classifyAiReferral(event({
      requestUrl: 'https://example.com/foo?utm_source=chatgpt.com',
      queryString: 'utm_source=chatgpt.com',
      referer: 'https://chatgpt.com/c/abc',
    }))
    expect(result?.evidenceType).toBe('referer')
  })

  it('prefers request-URL UTM over referer-URL UTM when both are present', () => {
    // The two UTM signals would normally agree, but when they don't we trust
    // the request URL (closer to the landing event) over the referer URL.
    const result = classifyAiReferral(event({
      requestUrl: 'https://example.com/foo?utm_source=chatgpt.com',
      queryString: 'utm_source=chatgpt.com',
      referer: 'https://example.com/other?utm_source=perplexity.ai',
    }))
    expect(result).toMatchObject({ sourceDomain: 'chatgpt.com', evidenceType: 'utm' })
  })

  it('returns null when referer UTM points at a non-AI source', () => {
    expect(classifyAiReferral(event({
      queryString: null,
      referer: 'https://example.com/landing?utm_source=newsletter',
    }))).toBeNull()
  })

  it('rolls referer-utm referrals into hourly buckets', () => {
    const report = buildTrafficProbeReport([
      event({
        eventId: 'asset-1',
        observedAt: '2026-05-01T13:05:00.000Z',
        requestUrl: 'https://example.com/_next/static/chunks/page.js',
        path: '/_next/static/chunks/page.js',
        userAgent: 'Mozilla/5.0',
        referer: 'https://example.com/blog/post?utm_source=chatgpt.com',
      }),
    ], { generatedAt: '2026-05-01T14:00:00.000Z' })

    expect(report.totals.aiReferralHits).toBe(1)
    expect(report.totals.aiReferralSessions).toBe(1)
    expect(report.aiReferralEventsHourly).toEqual([
      expect.objectContaining({
        product: 'ChatGPT',
        sourceDomain: 'chatgpt.com',
        evidenceType: 'referer-utm',
        landingPathNormalized: '/blog/post',
        hits: 1,
      }),
    ])
  })

  it('counts each visit from an AI engine once, not its later pages, assets and API calls', () => {
    // Every request a page makes, and every page opened from it, carries the
    // landing URL (and its utm) on its referer for as long as the visit lasts.
    const at = (seconds: number) => new Date(Date.parse('2026-10-28T14:00:00.000Z') + seconds * 1000).toISOString()
    const seenLanding = 'https://example.com/products/linen-shirt?utm_source=chatgpt.com'
    const cachedLanding = 'https://example.com/?utm_source=chatgpt.com'
    const phone = (eventId: string, seconds: number, overrides: Partial<NormalizedTrafficRequest>) => event({
      eventId, observedAt: at(seconds), userAgent: IPHONE_SAFARI, remoteIp: '198.51.100.23', ...overrides,
    })
    const laptop = (eventId: string, seconds: number, overrides: Partial<NormalizedTrafficRequest>) => event({
      eventId, observedAt: at(seconds), userAgent: WINDOWS_EDGE, remoteIp: '203.0.113.41', ...overrides,
    })
    const report = buildTrafficProbeReport([
      // The logs saw this landing page.
      phone('landing', 0, { requestUrl: seenLanding, path: '/products/linen-shirt', queryString: 'utm_source=chatgpt.com' }),
      phone('script', 1, { path: '/assets/app.js', referer: seenLanding }),
      phone('same-page-again', 3, { path: '/products/linen-shirt', queryString: 'utm_source=chatgpt.com', referer: seenLanding }),
      phone('api', 75, { method: 'POST', path: '/api/storefront', referer: seenLanding }),
      phone('api-later', 300, { method: 'POST', path: '/api/storefront', referer: seenLanding }),
      phone('next-page', 420, { path: '/collections/sale', referer: seenLanding }),
      // Another answer sends the same person again: a new arrival.
      phone('second-click', 600, { path: '/products/rain-jacket', referer: 'https://chatgpt.com/' }),
      // A page cache served this landing page, so only what it loaded reached the logs.
      // A call answered with a redirect is a hop, never the arrival.
      laptop('cached-cart-redirect', 20, { path: '/cart.js', status: 302, referer: cachedLanding }),
      laptop('cached-script', 30, { path: '/_next/static/chunks/app.js', referer: cachedLanding }),
      laptop('cached-api', 150, { path: '/api/cart', referer: cachedLanding }),
      laptop('cached-next-page', 260, { path: '/pricing', referer: cachedLanding }),
    ], { generatedAt: '2026-10-28T15:00:00.000Z' })

    expect(report.totals.aiReferralHits).toBe(11)
    expect(report.totals.aiReferralSessions).toBe(3)
    expect(report.aiReferralEventsHourly).toEqual([
      expect.objectContaining({ evidenceType: 'referer-utm', landingPathNormalized: '/', status: 200, hits: 1 }),
      expect.objectContaining({ evidenceType: 'utm', landingPathNormalized: '/products/linen-shirt', hits: 1 }),
      expect.objectContaining({ evidenceType: 'referer', landingPathNormalized: '/products/rain-jacket', hits: 1 }),
    ])
  })

  it('covers a later same-site request with any stored arrival of the same engine within the lookback, on any of the project domains', () => {
    const day = 24 * 60 * 60_000
    const requestAt = '2026-10-28T14:00:00.000Z'
    const daysBefore = (days: number) => Date.parse(requestAt) - days * day
    const arrival = (days: number) => ({ at: daysBefore(days), standIn: false })
    const stored = new Map([
      ['198.51.100.23\tChatGPT', [arrival(29)]],
      ['198.51.100.24\tChatGPT', [arrival(31)]],
      // A newer arrival is stored too, as when a delayed batch or a backfill reads an older window.
      ['198.51.100.25\tChatGPT', [arrival(2), arrival(-1)]],
      // Stored only after this request.
      ['198.51.100.26\tChatGPT', [arrival(-1)]],
    ])
    // The request's host is the canonical domain; the referer is the project's other shop domain.
    const onShop = (eventId: string, remoteIp: string, observedAt = requestAt) => event({
      eventId, observedAt, remoteIp, userAgent: IPHONE_SAFARI, host: 'example.com', path: '/api/cart', referer: 'https://shop.example.net/?utm_source=chatgpt.com',
    })
    const result = findAiReferralFollowOns([
      onShop('within-lookback', '198.51.100.23'),
      // A click from an answer always arrives, whatever came before.
      event({ eventId: 'from-chatgpt', observedAt: '2026-10-28T14:01:00.000Z', remoteIp: '198.51.100.23', userAgent: IPHONE_SAFARI, referer: 'https://chatgpt.com/' }),
      onShop('past-lookback', '198.51.100.24'),
      onShop('between-stored', '198.51.100.25'),
      onShop('before-stored', '198.51.100.26'),
      onShop('after-batch-arrival', '198.51.100.26', '2026-10-28T14:05:00.000Z'),
    ], {
      actorKey: (request, product) => `${request.remoteIp}\t${product}`,
      known: actors => new Map(actors.flatMap(actor => stored.has(actor) ? [[actor, stored.get(actor)!] as const] : [])),
      siteDomains: ['https://www.example.com/', 'shop.example.net'],
    })

    expect([...result.eventIds].sort()).toEqual(['after-batch-arrival', 'between-stored', 'within-lookback'])
    expect(result.arrivals).toEqual(new Map([
      ['198.51.100.24\tChatGPT', [{ at: Date.parse(requestAt), standIn: true }]],
      ['198.51.100.26\tChatGPT', [{ at: Date.parse(requestAt), standIn: true }]],
      ['198.51.100.23\tChatGPT', [{ at: Date.parse('2026-10-28T14:01:00.000Z'), standIn: false }]],
    ]))
  })

  it('does not count a landing again when its own later request reached ingest first', () => {
    const landingAt = Date.parse('2026-10-28T14:00:00.000Z')
    const landing = (eventId: string, remoteIp: string) => event({
      eventId, observedAt: '2026-10-28T14:00:00.000Z', remoteIp, userAgent: IPHONE_SAFARI, path: '/products/linen-shirt', queryString: 'utm_source=chatgpt.com',
    })
    const stored = new Map([
      // A script of this landing page reached ingest first and stood in for it.
      ['198.51.100.23\tChatGPT', [{ at: landingAt + 400, standIn: true }]],
      // A stand-in more than a visit's idle window later belongs to another visit.
      ['198.51.100.24\tChatGPT', [{ at: landingAt + 31 * 60_000, standIn: true }]],
      // A landing seen from outside is a separate click, never this one.
      ['198.51.100.25\tChatGPT', [{ at: landingAt + 400, standIn: false }]],
    ])
    const result = findAiReferralFollowOns([
      landing('counted-already', '198.51.100.23'),
      landing('another-visit', '198.51.100.24'),
      landing('another-click', '198.51.100.25'),
    ], {
      actorKey: (request, product) => `${request.remoteIp}\t${product}`,
      known: actors => new Map(actors.flatMap(actor => stored.has(actor) ? [[actor, stored.get(actor)!] as const] : [])),
    })

    expect([...result.eventIds]).toEqual(['counted-already'])
    expect(result.arrivals).toEqual(new Map([
      ['198.51.100.24\tChatGPT', [{ at: landingAt, standIn: false }]],
      ['198.51.100.25\tChatGPT', [{ at: landingAt, standIn: false }]],
    ]))
  })

  it('counts each engine apart: one engine\'s arrival does not cover another engine\'s requests', () => {
    const at = (seconds: number) => new Date(Date.parse('2026-10-28T14:00:00.000Z') + seconds * 1000).toISOString()
    const visitor = { remoteIp: '198.51.100.23', userAgent: IPHONE_SAFARI }
    const report = buildTrafficProbeReport([
      event({ ...visitor, eventId: 'chatgpt-landing', observedAt: at(0), path: '/products/linen-shirt', queryString: 'utm_source=chatgpt.com' }),
      // Later the same person opens a cached page from a Perplexity answer: only what it loads reaches the logs.
      event({ ...visitor, eventId: 'perplexity-script', observedAt: at(600), path: '/_next/static/chunks/app.js', referer: 'https://example.com/?utm_source=perplexity.ai' }),
      event({ ...visitor, eventId: 'perplexity-api', observedAt: at(660), path: '/api/cart', referer: 'https://example.com/?utm_source=perplexity.ai' }),
    ], { generatedAt: '2026-10-28T15:00:00.000Z' })

    expect(report.totals.aiReferralHits).toBe(3)
    expect(report.totals.aiReferralSessions).toBe(2)
    expect(report.aiReferralEventsHourly).toHaveLength(2)
    expect(report.aiReferralEventsHourly).toEqual(expect.arrayContaining([
      expect.objectContaining({ product: 'ChatGPT', evidenceType: 'utm', landingPathNormalized: '/products/linen-shirt', hits: 1 }),
      expect.objectContaining({ product: 'Perplexity', evidenceType: 'referer-utm', landingPathNormalized: '/', hits: 1 }),
    ]))
  })

  it('normalizes high-cardinality path IDs without rewriting ordinary slugs', () => {
    expect(normalizeTrafficPathPattern('/blog/how-to-rank-in-ai')).toBe('/blog/how-to-rank-in-ai')
    expect(normalizeTrafficPathPattern('/products/12345/reviews')).toBe('/products/:id/reviews')
    expect(normalizeTrafficPathPattern('/orders/018f6ff2-34ab-7c12-a5c0-9c8a8f2d1111')).toBe('/orders/:id')
  })

  it('joins cited URLs and stored paths on the same NFC page key, preserving case and escaping delimiters', () => {
    const word = fc.array(fc.constantFrom('é', 'e\u0301', 'A', '本', '𐐀', ' ', 'ñ', 'ü\u0301', '~', '(', ')', "'"), { maxLength: 10 })
    fc.assert(fc.property(word, fc.nat(), (letters, id) => {
      // A fixed slug prefix keeps the text out of the numeric and hex ID classes.
      const slug = 'Page-' + letters.join('')
      const escaped = encodeURIComponent(slug.normalize('NFC'))
      const expected = `/blog/:id/${escaped}`
      const encoded = encodeURIComponent(slug.normalize('NFD')).replace(/%[0-9A-F]{2}/g, part => part.toLowerCase())
      expect(trafficPagePath(`https://www.acme.example/blog/${id}/${slug}/?utm_source=chatgpt.com#plans`)).toBe(expected)
      expect(trafficPagePath(`/blog/:id/${encoded}//`)).toBe(expected)
    }), { seed: 1713, numRuns: 24, examples: [[['é', ' ', 'A', 'e\u0301'], 2024], [['𐐀', '~', '(', ')', "'"], 0]] })
  })

  it('retains invalid UTF-8 bytes without swallowing valid or composing characters beside them', () => {
    // Include overlong forms, a surrogate, truncated sequences and code points past U+10FFFF.
    const invalid = '%C0%80/%ED%A0%80/%F0%80%80%80/%F4%90%80%80/%F5%80%80%80'
    const raw = `/caf%e9/e%CC%81%FF/%c3%a9%ff/%E0%80%80%C3%A9/%E2%C3%BC%CC%81/${invalid}/%E2%82%C3%A9`
    expect(trafficPagePath(raw)).toBe(`/caf%E9/%C3%A9%FF/%C3%A9%FF/%E0%80%80%C3%A9/%E2%C7%98/${invalid}/%E2%82%C3%A9`)
    // Kaithi letter ba and nukta compose across two four-byte sequences.
    expect(trafficPagePath('/%F0%91%82%99%F0%91%82%BA/a%EF%BB%BFb/%EF%BB%BF')).toBe('/%F0%91%82%9A/a%EF%BB%BFb/%EF%BB%BF')
  })

  it('decodes safe characters and IDs while keeping path delimiters, escaped whitespace and lone percent signs', () => {
    expect(trafficPagePath("/~team/what's-new/%7eteam/what%27s-new")).toBe("/~team/what's-new/~team/what's-new")
    expect(trafficPagePath('https://acme.example/%7Eteam/wiki/Harbor_%28Maine%29/%61lex/v1%2E2')).toBe('/~team/wiki/Harbor_(Maine)/alex/v1.2')
    expect(trafficPagePath('/orders/%31%32%33/018f6ff2-34ab-7c12-a5c0-9c8a8f2d1111/')).toBe('/orders/:id/:id')
    expect(trafficPagePath('/a%2fb%3Fc%23d%25e/100%25/100%')).toBe('/a%2Fb%3Fc%23d%25e/100%25/100%25')
    expect(trafficPagePath('\u00A0/a b/a%C2%A0\uFEFF')).toBe('/a%20b/a%C2%A0')
    expect(trafficPagePath('https://acme.example/a b\u3000')).toBe('/a%20b')
    expect(trafficPagePath(' \t/café/caf%C3%A9/caf%c3%a9/cafe\u0301/cafe%CC%81/ \n')).toBe('/caf%C3%A9'.repeat(5))
  })

  it('resolves dot segments and backslashes without treating a double slash as a host', () => {
    expect(trafficPagePath('//double/slash')).toBe('//double/slash')
    expect(trafficPagePath('/a/.././pri\tcing\\b?ref=nav')).toBe('/pricing/b')
    expect(trafficPagePath('https://acme.example/a/../b\\c#plans')).toBe('/b/c')
    expect(trafficPagePath('/%2e%2e/pricing')).toBe('/pricing')
    expect(trafficPagePath('/..')).toBe('/')
    expect(trafficPagePath('https://acme.example')).toBe('/')
    expect(trafficPagePath('/')).toBe('/')
  })

  it('keys a long run of stray bytes without trying to decode each one', () => {
    // A request path is the client's to write: 2,700 lead bytes with nothing
    // after them, one failed decode each, made its key 17 times slower to write.
    const decode = vi.spyOn(TextDecoder.prototype, 'decode')
    try {
      expect(trafficPagePath(`/${'%E0'.repeat(2_700)}`)).toBe(`/${'%E0'.repeat(2_700)}`)
      expect(trafficPagePath(`/caf${'%C3%A9%E0'.repeat(900)}`)).toBe(`/caf${'%C3%A9%E0'.repeat(900)}`)
      expect(decode.mock.calls.length).toBeLessThan(10)
    } finally {
      decode.mockRestore()
    }
  })

  it('rejects non-HTTP links and relative references', () => {
    fc.assert(fc.property(fc.integer({ min: 1, max: 999 }), id => {
      const relative = `acme.example/pricing/${id}`
      expect(trafficPagePath(relative)).toBeNull()
      expect(trafficPagePath('ftp://' + relative)).toBeNull()
      expect(trafficPagePath('https://' + relative)).toBe('/pricing/:id')
    }), { seed: 1714, numRuns: 8 })
    expect(trafficPagePath('')).toBeNull()
    expect(trafficPagePath('   ')).toBeNull()
    expect(trafficPagePath('pricing')).toBeNull()
    expect(trafficPagePath('mailto:team@acme.example')).toBeNull()
  })

  it('rolls normalized events into crawler and AI-referral buckets', () => {
    const report = buildTrafficProbeReport([
      event({
        eventId: 'crawler-1',
        observedAt: '2026-05-01T12:10:00.000Z',
        path: '/blog/post-1',
        userAgent: 'Mozilla/5.0 GPTBot/1.2',
      }),
      event({
        eventId: 'crawler-2',
        observedAt: '2026-05-01T12:15:00.000Z',
        path: '/blog/post-1',
        userAgent: 'GPTBot/1.2',
      }),
      event({
        eventId: 'referral-1',
        observedAt: '2026-05-01T13:05:00.000Z',
        path: '/pricing',
        userAgent: 'Mozilla/5.0',
        referer: 'https://claude.ai/chat',
      }),
    ], { generatedAt: '2026-05-01T14:00:00.000Z' })

    expect(report.totals).toMatchObject({
      normalizedEvents: 3,
      crawlerHits: 2,
      aiReferralHits: 1,
      unknownHits: 0,
    })
    expect(report.crawlerEventsHourly).toEqual([
      expect.objectContaining({
        tsHour: '2026-05-01T12:00:00.000Z',
        botId: 'openai-gptbot',
        verificationStatus: 'claimed_unverified',
        pathNormalized: '/blog/post-1',
        hits: 2,
      }),
    ])
    expect(report.aiReferralEventsHourly).toEqual([
      expect.objectContaining({
        tsHour: '2026-05-01T13:00:00.000Z',
        product: 'Claude',
        landingPathNormalized: '/pricing',
        hits: 1,
      }),
    ])
    expect(report.topBots[0]).toEqual({ botId: 'openai-gptbot', operator: 'OpenAI', hits: 2 })
    expect(report.topAiReferrers[0]).toEqual({ sourceDomain: 'claude.ai', product: 'Claude', hits: 1 })
  })

  it('matches short-form utm_source tokens against the rule domain first label', () => {
    // Real sites frequently emit `utm_source=chatgpt` instead of the
    // fully-qualified `chatgpt.com`. Both should classify identically.
    expect(classifyAiReferral(event({
      referer: null,
      queryString: 'utm_source=chatgpt',
    }))).toMatchObject({ product: 'ChatGPT', evidenceType: 'utm' })
    expect(classifyAiReferral(event({
      referer: null,
      queryString: 'utm_source=perplexity',
    }))).toMatchObject({ product: 'Perplexity', evidenceType: 'utm' })
    expect(classifyAiReferral(event({
      referer: null,
      queryString: 'utm_source=claude',
    }))).toMatchObject({ product: 'Claude', evidenceType: 'utm' })
    // Non-rule short tokens stay unmatched.
    expect(classifyAiReferral(event({
      referer: null,
      queryString: 'utm_source=newsletter',
    }))).toBeNull()
  })

  it('routes Perplexity-User to ai-user-fetch, not crawler', () => {
    const evt = event({ userAgent: 'Mozilla/5.0 Perplexity-User/1.0' })
    expect(classifyCrawler(evt)).toBeNull()
    expect(classifyAiUserFetch(evt)).toMatchObject({
      botId: 'perplexity-user',
      operator: 'Perplexity',
      product: 'Perplexity-User',
      verificationStatus: 'claimed_unverified',
    })
  })

  it('routes Parallel and Amazon user-triggered fetchers outside crawler traffic', () => {
    const cases = [
      { userAgent: 'Shap-User/0.1.0', botId: 'parallel-shap-user', operator: 'Parallel' },
      { userAgent: 'Amzn-User/0.1', botId: 'amzn-user', operator: 'Amazon' },
    ]
    for (const candidate of cases) {
      const evt = event({ userAgent: candidate.userAgent })
      expect(classifyCrawler(evt)).toBeNull()
      expect(classifyAiUserFetch(evt)).toMatchObject({
        botId: candidate.botId,
        operator: candidate.operator,
      })
    }
  })

  it('routes Google-Agent to ai-user-fetch, not crawler', () => {
    // Google-Agent is Google's agentic fetcher — it "navigates the web
    // and performs actions upon user request" (Project Mariner et al.),
    // so it's a user-driven fetch, not bulk crawl. Google ships no
    // distinct Gemini fetch UA, making this the closest Google
    // equivalent to ChatGPT-User. The UA is browser-like with a
    // `compatible; Google-Agent;` token.
    const ua = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko; compatible; Google-Agent; +https://developers.google.com/crawling/docs/crawlers-fetchers/google-agent) Chrome/W.X.Y.Z Safari/537.36'
    const evt = event({ userAgent: ua })
    expect(classifyCrawler(evt)).toBeNull()
    expect(classifyAiUserFetch(evt)).toMatchObject({
      botId: 'google-agent',
      operator: 'Google',
      product: 'Google-Agent',
      verificationStatus: 'claimed_unverified',
    })
  })

  it('promotes Google-Agent to `verified` when the source IP is in Google\'s user-triggered range', () => {
    // An address in a prefix published in
    // `src/ip-ranges/google-user-triggered-agents.json`.
    const ua = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko; compatible; Google-Agent; +https://developers.google.com/crawling/docs/crawlers-fetchers/google-agent) Chrome/W.X.Y.Z Safari/537.36'
    expect(classifyAiUserFetch(event({ userAgent: ua, remoteIp: firstPublishedIp(googleUserAgentsRaw, 4) }))).toMatchObject({
      botId: 'google-agent',
      verificationStatus: 'verified',
    })
  })

  it('routes current and transitional Gemini Notebook fetchers to one user-fetch metric', () => {
    for (const userAgent of ['Google-GeminiNotebook', 'Google-NotebookLM']) {
      const evt = event({ userAgent })
      expect(classifyCrawler(evt)).toBeNull()
      expect(classifyAiUserFetch(evt)).toMatchObject({
        botId: 'google-gemini-notebook',
        operator: 'Google',
        product: 'Google-GeminiNotebook',
      })
    }
  })

  it('routes MistralAI-User to ai-user-fetch and MistralBot to crawler (disjoint)', () => {
    // The legacy `mistral-ai` rule collapsed both UAs under one id with
    // purpose='crawl', miscategorizing MistralAI-User as bulk crawl. The
    // split rule pair (`mistral-ai-user` / `mistral-bot`) keeps the two
    // operational signals disjoint, mirroring OpenAI's GPTBot vs.
    // ChatGPT-User split.
    const userEvent = event({ userAgent: 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; MistralAI-User/1.0; +https://docs.mistral.ai/robots)' })
    expect(classifyCrawler(userEvent)).toBeNull()
    expect(classifyAiUserFetch(userEvent)).toMatchObject({
      botId: 'mistral-ai-user',
      operator: 'Mistral AI',
      product: 'MistralAI-User',
    })

    const botEvent = event({
      userAgent: 'Mozilla/5.0 (compatible; MistralBot/1.0; +https://mistral.ai)',
    })
    expect(classifyAiUserFetch(botEvent)).toBeNull()
    expect(classifyCrawler(botEvent)).toMatchObject({
      botId: 'mistral-bot',
      operator: 'Mistral AI',
      product: 'MistralBot',
    })
  })

  it('leaves a Claude bot no rule names to the unrecognized agents, not ClaudeBot training', () => {
    // A bot Anthropic adds later has no rule until one is written. It must
    // not be counted as ClaudeBot training; stored as an unrecognized agent,
    // it raises `traffic.agent.discovered` instead.
    const userAgent = 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Claude-IndexBot/1.0; +claude-indexbot@anthropic.com)'
    const report = buildTrafficProbeReport([event({ userAgent, observedAt: '2026-11-10T09:15:00.000Z', path: '/guide' })])

    expect(report.crawlerEventsHourly).toEqual([])
    expect(report.unrecognizedAgentEventsHourly).toEqual([
      { tsHour: '2026-11-10T09:00:00.000Z', agentName: 'claude-indexbot', hits: 1, sampledUserAgent: userAgent, sampledPath: '/guide' },
    ])
  })

  it('routes Claude-User to ai-user-fetch, not crawler', () => {
    // Anthropic's on-behalf-of-user fetcher. Before the `claude-user` rule
    // this UA fell through to the `unknown` bucket entirely.
    const evt = event({ userAgent: 'Mozilla/5.0 (compatible; Claude-User/1.0; +Anthropic)' })
    expect(classifyCrawler(evt)).toBeNull()
    expect(classifyAiUserFetch(evt)).toMatchObject({
      botId: 'claude-user',
      operator: 'Anthropic',
      product: 'Claude-User',
      verificationStatus: 'claimed_unverified',
    })
  })

  it('routes Claude-Agent to ai-user-fetch, not crawler', () => {
    // Anthropic-hosted browsers acting for a person send a real Chrome UA
    // with a `compatible; Claude-Agent/1.0` token. Before its rule no rule
    // matched it: traffic stored it as the unrecognized agent `claude-agent`
    // and journeys read it as a person's browser.
    const evt = event({ userAgent: CLAUDE_AGENT_UA })
    expect(classifyCrawler(evt)).toBeNull()
    expect(classifyAiUserFetch(evt)).toMatchObject({
      botId: 'claude-agent',
      operator: 'Anthropic',
      product: 'Claude-Agent',
      verificationStatus: 'claimed_unverified',
    })
    // Anthropic says to match the token, which may come without a version.
    expect(classifyAiUserFetch(event({
      userAgent: CLAUDE_AGENT_UA.replace('Claude-Agent/1.0', 'Claude-Agent'),
    }))).toMatchObject({ botId: 'claude-agent' })
  })

  it('does not count third-party tools named after Claude as Claude-Agent', () => {
    for (const userAgent of [
      'claude-agent/0.3.1 (+https://github.com/someone/claude-agent)',
      'Mozilla/5.0 (compatible; my-claude-agent/1.0)',
      'claude-agent-sdk/0.1.30 (sdk-ts)',
      'python-httpx/0.27 claude-agent-sdk-python/0.0.20',
    ]) {
      expect(classifyAiUserFetch(event({ userAgent })), userAgent).toBeNull()
    }
  })

  it('promotes Claude-Agent using Anthropic\'s Claude-Agent egress list', () => {
    expect(classifyAiUserFetch(event({
      userAgent: CLAUDE_AGENT_UA,
      remoteIp: firstPublishedIp(claudeAgentRaw, 4),
    }))).toMatchObject({
      botId: 'claude-agent',
      verificationStatus: 'verified',
      verificationManifest: vendoredManifest(claudeAgentRaw),
    })
  })

  it('carries verification manifest provenance into crawler and user-fetch buckets', () => {
    const report = buildTrafficProbeReport([
      event({
        eventId: 'claude-bot',
        userAgent: 'Mozilla/5.0 (compatible; ClaudeBot/1.0; +claudebot@anthropic.com)',
        remoteIp: ANTHROPIC_IP,
      }),
      event({
        eventId: 'claude-user',
        userAgent: 'Mozilla/5.0 (compatible; Claude-User/1.0; +Anthropic)',
        remoteIp: ANTHROPIC_IP,
      }),
    ])

    expect(report.crawlerEventsHourly[0]).toMatchObject({
      botId: 'anthropic-claudebot',
      verificationStatus: 'verified',
      verificationManifest: ANTHROPIC_MANIFEST,
    })
    expect(report.aiUserFetchEventsHourly[0]).toMatchObject({
      botId: 'claude-user',
      verificationStatus: 'verified',
      verificationManifest: ANTHROPIC_MANIFEST,
    })
  })

  it('sorts crawler and user-fetch buckets by verification status independent of input order', () => {
    const crawlerVerified = event({
      eventId: 'crawler-verified',
      userAgent: 'ClaudeBot/1.0',
      remoteIp: ANTHROPIC_IP,
    })
    const crawlerClaimed = event({
      eventId: 'crawler-claimed',
      userAgent: 'ClaudeBot/1.0',
      remoteIp: '192.0.2.1',
    })
    const userFetchVerified = event({
      eventId: 'user-fetch-verified',
      userAgent: 'Claude-User/1.0',
      remoteIp: ANTHROPIC_IP,
    })
    const userFetchClaimed = event({
      eventId: 'user-fetch-claimed',
      userAgent: 'Claude-User/1.0',
      remoteIp: '192.0.2.1',
    })

    const forward = buildTrafficProbeReport([
      crawlerVerified,
      crawlerClaimed,
      userFetchVerified,
      userFetchClaimed,
    ])
    const reverse = buildTrafficProbeReport([
      userFetchClaimed,
      userFetchVerified,
      crawlerClaimed,
      crawlerVerified,
    ])

    expect(forward.crawlerEventsHourly).toEqual(reverse.crawlerEventsHourly)
    expect(forward.aiUserFetchEventsHourly).toEqual(reverse.aiUserFetchEventsHourly)
    expect(forward.crawlerEventsHourly.map(bucket => bucket.verificationStatus)).toEqual([
      'claimed_unverified',
      'verified',
    ])
    expect(forward.aiUserFetchEventsHourly.map(bucket => bucket.verificationStatus)).toEqual([
      'claimed_unverified',
      'verified',
    ])
  })

  it('rolls ChatGPT-User hits into the ai-user-fetch bucket, not crawler', () => {
    // End-to-end: the rollup must keep user-fetch hits and bulk-crawl hits
    // in disjoint buckets. Counting ChatGPT-User into `crawlerHits` is the
    // bug this whole change is built to fix.
    const report = buildTrafficProbeReport([
      event({
        eventId: 'cu-1',
        observedAt: '2026-05-01T13:05:00.000Z',
        path: '/blog/post-1',
        userAgent: 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; ChatGPT-User/1.0; +https://openai.com/bot',
      }),
      event({
        eventId: 'cu-2',
        observedAt: '2026-05-01T13:10:00.000Z',
        path: '/blog/post-1',
        userAgent: 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; ChatGPT-User/1.0; +https://openai.com/bot',
      }),
      event({
        eventId: 'gpt-1',
        observedAt: '2026-05-01T13:15:00.000Z',
        path: '/blog/post-1',
        userAgent: 'GPTBot/1.0',
      }),
    ], { generatedAt: '2026-05-01T14:00:00.000Z' })

    expect(report.totals.crawlerHits).toBe(1)
    expect(report.totals.aiUserFetchHits).toBe(2)
    expect(report.crawlerEventsHourly).toEqual([
      expect.objectContaining({
        botId: 'openai-gptbot',
        pathNormalized: '/blog/post-1',
        hits: 1,
      }),
    ])
    expect(report.aiUserFetchEventsHourly).toEqual([
      expect.objectContaining({
        tsHour: '2026-05-01T13:00:00.000Z',
        botId: 'openai-chatgpt-user',
        operator: 'OpenAI',
        product: 'ChatGPT-User',
        verificationStatus: 'claimed_unverified',
        pathNormalized: '/blog/post-1',
        hits: 2,
      }),
    ])
  })

  it('keeps the newest sampleLimit events instead of the oldest', () => {
    // Pulls run timestamp-asc — a FIFO cap would surface only the oldest
    // events in the window, the least useful slice for classifier debugging.
    const events = Array.from({ length: 5 }, (_, i) => event({
      eventId: `e-${i}`,
      observedAt: `2026-05-01T12:0${i}:00.000Z`,
      path: `/p${i}`,
    }))
    const report = buildTrafficProbeReport(events, { sampleLimit: 2 })
    expect(report.samples.map((s) => s.eventId)).toEqual(['e-3', 'e-4'])
  })
})

describe('classifier rule order', () => {
  it('partitions a mixed batch of every rule token into exactly one trusted channel per hit', () => {
    const tokens = ruleTokens()
    const events = tokens.map(({ token, classifierUserAgent }) => event({ eventId: token, userAgent: classifierUserAgent }))
    const report = buildTrafficProbeReport(events, { sampleLimit: events.length, scannerBurstEventIds: new Set() })
    const userFetches = tokens.filter(entry => entry.purpose === 'user-agent').length
    expect(report.totals).toMatchObject({
      crawlerHits: tokens.length - userFetches,
      aiUserFetchHits: userFetches,
      aiUserFetchLikelyFakeHits: 0,
      unknownHits: 0,
    })
    // Matching totals can hide a collision if two rules swap hits.
    expect(report.samples.map(({ eventId, crawler, aiUserFetch }) =>
      [eventId, crawler?.botId ?? null, aiUserFetch?.botId ?? null],
    )).toEqual(tokens.map(({ token, purpose, ruleId }) =>
      purpose === 'user-agent' ? [token, null, ruleId] : [token, ruleId, null],
    ))
  })
})
