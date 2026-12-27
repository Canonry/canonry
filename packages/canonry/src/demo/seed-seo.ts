import { eq } from 'drizzle-orm'
import {
  RunKinds, RunStatuses, RunTriggers, SeoAdapterOutcomes, SeoCapabilities, SeoKeywordGapModes, SeoMarketRankingSearchStatuses, SeoProviders,
  SeoRunStatuses, SeoScopeKinds, SeoTargetKinds, emptySeoResults, measurementPlanV2Schema, queryClassSchema, seoKeywordGapComparison,
  type MeasurementPlanV2, type SeoAdapterRequest, type SeoMarketRanking, type SeoProfileInput, type SeoProvenance, type SeoResults, type SeoTarget,
} from '@canonry/canonry-contracts'
import { measurementPlans, measurementPlanVersions, runs, seoJobs, seoProfiles, seoTasks, type DatabaseClient } from '@canonry/canonry-db'
import { harborProperties } from './portfolio.js'
import { SUMMIT_COMPETITORS } from './summit-sweeps.js'
import type { DemoSeedContext } from './types.js'

/** Fictional Summit searches at the newest reading. The ones AI Visibility also tracks use its exact words. */
const SUMMIT_SEARCHES: ReadonlyArray<{ keyword: string; path: string; rank: number; volume: number; visits: number }> = [
  { keyword: 'roof repair near me', path: '/services/roof-repair/', rank: 2, volume: 4400, visits: 520 },
  { keyword: 'emergency roof leak repair', path: '/services/roof-repair/leak-repair/', rank: 3, volume: 1900, visits: 214 },
  { keyword: 'asphalt shingle roof replacement', path: '/services/roof-replacement/asphalt-shingles/', rank: 4, volume: 1600, visits: 128 },
  { keyword: 'roof repair contractor near me', path: '/services/roof-repair/', rank: 5, volume: 1300, visits: 82 },
  { keyword: 'storm damage roof repair', path: '/services/roof-repair/storm-damage/', rank: 6, volume: 1300, visits: 66 },
  { keyword: 'roof inspection', path: '/services/roof-inspection/', rank: 7, volume: 1900, visits: 61 },
  { keyword: 'seamless gutter installation', path: '/services/gutters/seamless-gutters/', rank: 8, volume: 1000, visits: 31 },
  { keyword: 'storm damage roof repair and insurance claims', path: '/guides/filing-a-roof-insurance-claim/', rank: 9, volume: 390, visits: 11 },
  { keyword: 'how much does a roof replacement cost', path: '/guides/how-much-does-a-roof-replacement-cost/', rank: 11, volume: 6600, visits: 58 },
  { keyword: 'roof replacement cost', path: '/guides/how-much-does-a-roof-replacement-cost/', rank: 12, volume: 5400, visits: 44 },
  { keyword: 'best metal roof installer', path: '/services/roof-replacement/metal-roofing/', rank: 14, volume: 880, visits: 7 },
  { keyword: 'metal vs asphalt shingles', path: '/guides/metal-vs-asphalt-shingles/', rank: 15, volume: 1200, visits: 8 },
  { keyword: 'emergency roof tarping', path: '/services/roof-repair/emergency-tarping/', rank: 17, volume: 720, visits: 4 },
  { keyword: 'gutter guards installed', path: '/services/gutters/gutter-guards/', rank: 19, volume: 590, visits: 2 },
  { keyword: 'flat roof repair', path: '/services/flat-roofing/', rank: 24, volume: 1900, visits: 3 },
]

/** Fictional searches and Google positions for each market's non-brand queries, one search per query. */
function demoMarketRankings(plan: MeasurementPlanV2, input: SeoProfileInput, target: SeoTarget, capturedAt: string, daysAgo: number): Array<{ request: SeoAdapterRequest; row: SeoMarketRanking }> {
  const settings = input.rankings!
  const text = new Map(plan.querySnapshots.map(snapshot => [snapshot.queryId, snapshot.queryText]))
  const nonBrand = new Set(plan.assignments.filter(assignment => assignment.queryClass === queryClassSchema.enum['non-brand']).map(assignment => `${assignment.targetKey}:${assignment.queryId}`))
  // Every Harbor group pins the two rivals the project tracks, so each market's query is tracked against both.
  const competitors = [...new Set(plan.groups.flatMap(group => group.competitors.map(competitor => competitor.domain)))].sort()
  return (plan.reportingScopes ?? []).flatMap(market => {
    const location = settings.locations.find(item => item.key === market.stableKey)!
    const queryIds = [...new Set(market.usageEdges.filter(edge => nonBrand.has(`${edge.targetKey}:${edge.queryId}`)).map(edge => edge.queryId))]
    return queryIds.map((queryId, index) => {
      const queryText = text.get(queryId)!
      // The resort ranks near the top, villas lower, and the last villa stays outside the checked results.
      const marketIndex = (plan.reportingScopes ?? []).indexOf(market)
      const agePenalty = daysAgo >= 105 ? 8 : daysAgo >= 70 ? 5 : daysAgo >= 38 ? 4 : daysAgo >= 8 ? 2 : 0
      const rank = index === 3 ? null : [3, 7, 14][index]! + agePenalty + (daysAgo === 1 ? 0 : marketIndex % 3)
      const context = { marketKey: market.stableKey, marketLabel: market.label, regionKey: market.groupKey ?? null, regionLabel: market.groupKey ? plan.groups.find(group => group.stableKey === market.groupKey)?.label ?? null : null, queryId, queryText, queryClass: queryClassSchema.enum['non-brand'] }
      const provenance: SeoProvenance = { provider: SeoProviders.dataforseo, dataset: 'demo-market-rankings', engine: 'google', locationCode: location.locationCode, languageCode: input.languageCode, device: settings.device, collectedAt: capturedAt, sourceUpdatedAt: capturedAt }
      return {
        request: { capability: SeoCapabilities['market-rankings'], target, keywords: [queryText], locationCode: location.locationCode, languageCode: input.languageCode, limit: input.limit, tag: '', search: { device: settings.device, depth: settings.depth, locationLabel: location.label, markets: [{ context, competitors }] } },
        row: {
          ...context, searchText: queryText, locationLabel: location.label, target, searchStatus: SeoMarketRankingSearchStatuses.completed, rankOrganic: rank, rankAbsolute: rank === null ? null : rank + 2,
          url: rank === null ? null : `https://${target.value}/destinations/${market.stableKey.replace(/^market-/, '')}/`, depth: settings.depth,
          competitors: competitors.map((domain, competitorIndex) => ({ domain, rankOrganic: 2 + competitorIndex * 3 + index })),
          provenance,
        },
      }
    })
  })
}

/** Fictional saved SEO observations. No adapter, credentials, or provider work. */
export function seedDemoSeo(db: DatabaseClient, context: DemoSeedContext): void {
  db.transaction(tx => {
    for (const project of [context.simple, context.portfolio]) {
      const version = tx.select({ version: measurementPlanVersions }).from(measurementPlans).innerJoin(measurementPlanVersions, eq(measurementPlans.activeVersionId, measurementPlanVersions.id)).where(eq(measurementPlans.projectId, project.id)).get()?.version
      const plan = version ? measurementPlanV2Schema.parse(JSON.parse(version.canonicalJson)) : null
      const properties = harborProperties()
      const keywords = plan
        ? properties.map(property => `luxury resorts in ${property.market.label.toLowerCase()} with ${['oceanfront pools', 'family suites', 'spa packages', 'waterfront dining'][property.number - 1]}`)
        : SUMMIT_SEARCHES.map(search => search.keyword)
      // The newest reading: Harbor's figures step down its property list, Summit's come from its own table.
      const searches = plan
        ? properties.map((property, index) => ({ path: property.path, rank: index + 2, volume: 2400 + index * 320, visits: 420 - index * 25 }))
        : SUMMIT_SEARCHES
      const competitors: SeoTarget[] = (plan
        ? [...new Set(plan.groups.flatMap(group => group.competitors.map(competitor => competitor.domain)))].sort()
        : SUMMIT_COMPETITORS.map(competitor => competitor.domain)
      ).map(value => ({ kind: SeoTargetKinds.domain, value, includeSubdomains: true }))
      const missingKeywords = plan
        ? ['pet friendly resorts in key west', 'coastal maine resorts with private beaches']
        : ['tile roof repair', 'solar panel roof preparation', 'roof financing no credit check', 'cedar shake roof repair', 'skylight replacement cost', 'attic ventilation installer']
      const base: SeoProfileInput = {
        name: 'Whole site', connectionId: 'demo-seo',
        capabilities: [SeoCapabilities['keyword-metrics'], SeoCapabilities['domain-intelligence'], SeoCapabilities['ranked-keywords']],
        targets: [{ kind: SeoTargetKinds.domain, value: project.domain, includeSubdomains: true }],
        keywords, locationCode: 2840, languageCode: 'en', limit: 100,
        scope: { kind: SeoScopeKinds.project, ...(version ? { expectedPlanRevision: version.revision } : {}) },
      }
      // Whole-domain research belongs only to Whole site; scoped profiles retain the base capabilities below.
      const profiles: Array<{ id: string; input: SeoProfileInput }> = [{ id: 'all-site', input: {
        ...base, competitors, capabilities: [...base.capabilities, SeoCapabilities['competitor-discovery'], SeoCapabilities['keyword-gaps']],
      } }]
      if (plan && version) {
        for (const scope of [
          ...plan.groups.map(group => ({ kind: SeoScopeKinds.group, key: group.stableKey, label: group.label, targetKeys: group.targetKeys })),
          ...(plan.reportingScopes ?? []).map(market => ({ kind: SeoScopeKinds.market, key: market.stableKey, label: market.label, targetKeys: market.usageEdges.map(edge => edge.targetKey) })),
          ...plan.targets.map(target => ({ kind: SeoScopeKinds.property, key: target.stableKey, label: target.label, targetKeys: [target.stableKey] })),
        ]) {
          profiles.push({ id: `${scope.kind}-${scope.key}`, input: {
            ...base, name: `${scope.label} · ${scope.kind}`, targets: [],
            capabilities: [SeoCapabilities['keyword-metrics']],
            keywords: properties.flatMap((property, index) => scope.targetKeys.includes(property.key) ? [keywords[index]!] : []),
            scope: { kind: scope.kind, key: scope.key, expectedPlanRevision: version.revision },
          } })
        }
        const city = new Map(properties.map(property => [`market-${property.market.key}`, `${property.market.city}, ${property.market.region}`]))
        profiles.push({ id: 'market-rankings', input: {
          ...base, name: 'Market rankings', capabilities: [SeoCapabilities['market-rankings']], keywords: [],
          rankings: { locations: (plan.reportingScopes ?? []).map((market, index) => ({ key: market.stableKey, locationCode: 900_001 + index, label: city.get(market.stableKey) ?? market.label })), depth: 50, device: 'mobile', searchText: 'query' },
        } })
      }
      for (const { id: profileId, input } of profiles) {
        const rankingProfile = input.capabilities.includes(SeoCapabilities['domain-intelligence']) || input.capabilities.includes(SeoCapabilities['market-rankings'])
        const history = rankingProfile ? [146, 105, 70, 38, 8, 1] : [8, 1]
        const createdAt = new Date(context.now.getTime() - history[0]! * 86_400_000).toISOString()
        tx.insert(seoProfiles).values({ projectId: project.id, id: profileId, revision: 1, input, createdAt, updatedAt: createdAt }).run()
        for (const [index, daysAgo] of history.entries()) {
          const capturedAt = new Date(context.now.getTime() - daysAgo * 86_400_000).toISOString()
          const runId = `demo-seo-${project.id}-${profileId}-${daysAgo}`
          tx.insert(runs).values({ id: runId, projectId: project.id, kind: RunKinds['seo-sync'], status: RunStatuses.completed, trigger: RunTriggers.manual, createdAt: capturedAt, startedAt: capturedAt, finishedAt: capturedAt }).run()
          tx.insert(seoJobs).values({
            id: runId, runId, projectId: project.id, projectKey: project.id, profileId, profileRevision: 1,
            profile: input, scopeSnapshot: { mode: plan ? 'advanced' : 'simple', scope: input.scope, ...(version ? { planRevision: version.revision, planVersionId: version.id } : {}) },
            requestHash: runId, idempotencyKey: runId, principalId: 'public-demo-viewer',
            connectionId: input.connectionId, accountKey: 'demo-no-provider-account', buckets: [],
            status: SeoRunStatuses.completed, createdAt: capturedAt, startedAt: capturedAt, finishedAt: capturedAt,
          }).run()
          if (input.capabilities.includes(SeoCapabilities['market-rankings']) && plan && input.targets[0]) {
            for (const [index, { request, row }] of demoMarketRankings(plan, input, input.targets[0], capturedAt, daysAgo).entries()) {
              tx.insert(seoTasks).values({
                id: `${runId}-search-${index}`, jobId: runId, request: { ...request, tag: runId },
                status: SeoRunStatuses.completed, catalogRevision: 'demo', collectionOutcome: SeoAdapterOutcomes.completed,
                reservedMicros: 0, actualMicros: 0, receipts: [], results: { ...emptySeoResults(), marketRankings: [row] }, startedAt: capturedAt, finishedAt: capturedAt,
              }).run()
            }
            continue
          }
          const target = input.targets[0] ?? null
          // Shared-gap observations and ranked searches use the same saved target positions and pages.
          const ranked = target ? input.keywords.map((keyword, index) => ({
            target, keyword, url: `https://${project.domain}${searches[index]!.path}`,
            rankOrganic: searches[index]!.rank + (daysAgo === 1 ? 0 : 2), rankAbsolute: searches[index]!.rank + (daysAgo === 1 ? 2 : 4), searchVolume: searches[index]!.volume,
            estimatedTraffic: searches[index]!.visits, cpcUsd: 2.4 + index * 0.65, keywordDifficulty: 28 + index * 3,
            serpFeatures: index % 2 === 0 ? ['local_pack', 'people_also_ask'] : ['people_also_ask'],
          })) : []
          for (const capability of input.capabilities) {
            const provenance: SeoProvenance = { provider: SeoProviders.dataforseo, dataset: `demo-${capability}`, engine: 'google', locationCode: input.locationCode, languageCode: input.languageCode, device: 'unspecified', collectedAt: capturedAt, sourceUpdatedAt: capturedAt }
            const results: SeoResults = emptySeoResults()
            if (capability === SeoCapabilities['keyword-gaps'] && target) {
              // Production dispatch stores shared and missing requests separately for each explicit rival.
              for (const [rivalIndex, competitor] of (input.competitors ?? []).entries()) {
                for (const mode of Object.values(SeoKeywordGapModes)) {
                  const rows = mode === SeoKeywordGapModes.shared ? ranked : missingKeywords.map((keyword, index) => ({
                    keyword, rankOrganic: null, url: null, searchVolume: 720 + index * 360, keywordDifficulty: 34 + index * 6, cpcUsd: 3.2 + index * 0.8,
                  }))
                  const keywordGaps = rows.map((row, index) => {
                    const competitorRankOrganic = row.rankOrganic === null ? 3 + index + rivalIndex : index % 2 === 0 ? Math.max(1, Math.floor(row.rankOrganic / 2) - rivalIndex) : row.rankOrganic + 2 + rivalIndex
                    return {
                      target, competitor, keyword: row.keyword, targetRankOrganic: row.rankOrganic, competitorRankOrganic,
                      targetUrl: row.url, competitorUrl: `https://${competitor.value}/guides/${row.keyword.replaceAll(' ', '-')}/`,
                      searchVolume: row.searchVolume, keywordDifficulty: row.keywordDifficulty, cpcUsd: row.cpcUsd,
                      ...seoKeywordGapComparison(row.rankOrganic, competitorRankOrganic), provenance,
                    }
                  })
                  tx.insert(seoTasks).values({
                    id: `${runId}-${capability}-${rivalIndex}-${mode}`, jobId: runId,
                    request: { capability, target, keywords: [], locationCode: input.locationCode, languageCode: input.languageCode, limit: input.limit, tag: runId, comparison: { competitor, mode } },
                    status: SeoRunStatuses.completed, catalogRevision: 'demo', collectionOutcome: SeoAdapterOutcomes.completed,
                    reservedMicros: 0, actualMicros: 0, receipts: [], results: { ...emptySeoResults(), keywordGaps }, startedAt: capturedAt, finishedAt: capturedAt,
                  }).run()
                }
              }
              continue
            }
            if (capability === SeoCapabilities['keyword-metrics']) {
              results.keywordMetrics = input.keywords.map(keyword => {
                const index = keywords.indexOf(keyword)
                const volume = searches[index]!.volume
                return {
                  keyword, searchVolume: volume, cpcUsd: 2.4 + index * 0.65, adCompetition: 0.52,
                  keywordDifficulty: 28 + index * 3, searchIntent: 'commercial', coreKeyword: null, provenance,
                  monthlySearches: Array.from({ length: 6 }, (_, month) => {
                    const date = new Date(Date.UTC(context.now.getUTCFullYear(), context.now.getUTCMonth() - 6 + month, 1))
                    return { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, searchVolume: Math.round(volume * (0.82 + month * 0.03)) }
                  }),
                }
              })
            } else if (capability === SeoCapabilities['domain-intelligence'] && target) {
              const scale = [0.61, 0.73, 0.79, 0.76, 0.92, 1][index]!
              const count = (advanced: number, simple: number) => Math.round((plan ? advanced : simple) * scale)
              results.domainIntelligence = [{ target, organicKeywords: count(3240, 486), estimatedOrganicTraffic: count(18400, 2750), estimatedOrganicTrafficValueUsd: count(46200, 9100), top1: count(126, 18), top2To3: count(284, 42), top4To10: count(812, 116), top11To20: count(640, 94), provenance }]
            } else if (capability === SeoCapabilities['ranked-keywords'] && target) {
              results.rankedKeywords = ranked.map(row => ({ ...row, provenance }))
            } else if (capability === SeoCapabilities['competitor-discovery'] && target) {
              const scale = [0.61, 0.73, 0.79, 0.76, 0.92, 1][index]!
              results.competitors = (input.competitors ?? []).map((competitor, rivalIndex) => ({
                target, domain: competitor.value, sharedKeywords: Math.round((plan ? 1412 - rivalIndex * 374 : 182 - rivalIndex * 48) * scale),
                averagePosition: 6.8 + rivalIndex * 2.4 + (daysAgo === 1 ? 0 : 1.2), organicKeywords: Math.round((plan ? 4260 - rivalIndex * 1400 : 620 - rivalIndex * 210) * scale),
                estimatedOrganicTraffic: Math.round((plan ? 26100 - rivalIndex * 10900 : 3140 - rivalIndex * 1210) * scale), provenance,
              }))
            }
            tx.insert(seoTasks).values({
              id: `${runId}-${capability}`, jobId: runId,
              request: { capability, target: capability === SeoCapabilities['keyword-metrics'] ? null : target, keywords: capability === SeoCapabilities['keyword-metrics'] ? input.keywords : [], locationCode: input.locationCode, languageCode: input.languageCode, limit: input.limit, tag: runId },
              status: SeoRunStatuses.completed, catalogRevision: 'demo', collectionOutcome: SeoAdapterOutcomes.completed,
              reservedMicros: 0, actualMicros: 0, receipts: [], results, startedAt: capturedAt, finishedAt: capturedAt,
            }).run()
          }
        }
      }
    }
  })
}
