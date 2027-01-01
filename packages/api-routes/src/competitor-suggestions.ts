import { eq } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import {
  competitorSuggestionsQuerySchema,
  CompetitorSuggestionStatuses,
  COMPETITOR_SUGGESTION_COUNT_UNITS,
  competitorAliasProjectIdentity,
  competitorIdentityAliases,
  effectiveBrandNames,
  hostOf,
  normalizeCompetitorDomain,
  parseWindow,
  repeatsAddress,
  surfaceClassFromCompetitorType,
  type CompetitorIdentityInput,
  type CompetitorSuggestionsResponse,
  validationError,
} from '@canonry/canonry-contracts'
import { domainClassifications } from '@canonry/canonry-db'
import { buildCompetitorSuggestions, mentionRankingAnswerBody, type CompetitorLandscapeSurfaceClass } from '@canonry/canonry-intelligence'
import { claimedCompetitorAdds, readStoredCompetitors } from './competitor-writes.js'
import { readMarketCompetitorPins } from './plan-competitors.js'
import { readCompetitorNames } from './competitor-names.js'
import { readMarketCompetitorNames } from './market-competitor-names.js'
import { resolveProject } from './helpers.js'
import { buildMentionShareInputs, projectQueryClassifier } from './mention-share-inputs.js'
import { COMPETITOR_SUGGESTION_MAX_ANSWER_ROWS, selectLandscapePinnedIdentities, selectLandscapePopulation } from './competitor-landscape.js'
import { activeMeasurementPlan } from './measurement-overview.js'

type RawQuery = {
  window?: string
  minAnswers?: string | number
  queryClass?: string
  groupKey?: string
  limit?: string | number
}

/** Stored-evidence candidate suggestions. This route never calls a provider or classifier. */
export async function competitorSuggestionRoutes(app: FastifyInstance) {
  app.get<{
    Params: { name: string }
    Querystring: RawQuery
  }>('/projects/:name/competitor-suggestions', async request => {
    const project = resolveProject(app.db, request.params.name)
    const parsed = competitorSuggestionsQuerySchema.safeParse({ ...request.query, ...(request.query.window !== undefined ? { window: parseWindow(request.query.window) } : {}) })
    if (!parsed.success) throw validationError('Invalid competitor suggestion query', { issues: parsed.error.issues })
    const filters = parsed.data
    const window = parseWindow(filters.window ?? '30d')
    const minAnswers = filters.minAnswers ?? 3
    const limit = filters.limit ?? 25
    const classifier = projectQueryClassifier(project)
    const activeV2 = activeMeasurementPlan(app.db, project.id)?.plan.schemaVersion === 2
    const queryClass = filters.queryClass ?? (classifier || activeV2 ? 'non-brand' : 'all')
    if (queryClass !== 'all' && !classifier && !activeV2) {
      throw validationError(`Query class "${queryClass}" needs a brand name or alias on this project. Add one, or omit queryClass for a pooled landscape.`)
    }
    const advancedScope = filters.groupKey ? undefined
      : activeV2
        ? 'all-markets'
        : undefined
    const population = selectLandscapePopulation(app, request.params.name, {
      window,
      queryClass,
      ...(filters.groupKey ? { groupKey: filters.groupKey } : {}),
      ...(advancedScope ? { scope: advancedScope } : {}),
    }, { answerTextCap: COMPETITOR_SUGGESTION_MAX_ANSWER_ROWS })
    const {
      advanced,
      eligibleSnapshots: answers,
      excludedProbeResults,
      excludedNonCompletedResults,
    } = population
    // Row count alone does not bound a stored read: long prose and wide source
    // lists also consume CPU. Refuse the exact read, never silently sample it.
    const maxAnswerCharacters = 200_000
    const maxEvidenceCharacters = 20_000_000
    const maxSourceReferences = 200_000
    let evidenceCharacters = 0
    let sourceReferences = 0
    for (const answer of answers) {
      const answerCharacters = answer.answerText?.length ?? 0
      evidenceCharacters += answerCharacters
      const sources = [...answer.citedDomains, ...(answer.sourceUrls ?? [])]
      sourceReferences += sources.length
      for (const source of sources) evidenceCharacters += source.length
      if (answerCharacters > maxAnswerCharacters || evidenceCharacters > maxEvidenceCharacters || sourceReferences > maxSourceReferences) {
        throw validationError('Competitor suggestions exceed the exact-read work limit. Narrow the window or select one Advanced market with groupKey and try again.', {
          reason: 'competitor-suggestions-work-limit', maxAnswerCharacters, maxEvidenceCharacters, maxSourceReferences,
          window, groupKey: filters.groupKey ?? null,
        })
      }
    }
    const stored = readStoredCompetitors(app.db, project.id)
    const storedTracked = stored.map(row => ({
      domain: row.domain,
      aliases: competitorIdentityAliases(row),
      autoAliases: row.autoAliases,
      blockedAliases: row.blockedAliases,
    }))
    const pins = readMarketCompetitorPins(app.db, project.id)
    const marketNames = readMarketCompetitorNames(app.db, project.id)
    const trackedByDomain = new Map<string, CompetitorIdentityInput>()
    for (const { domain, aliases, blockedAliases } of storedTracked) trackedByDomain.set(domain, { domain, aliases, blockedAliases })
    for (const pin of pins) {
      const existing = trackedByDomain.get(pin.domain)
      if (existing) existing.aliases = [...new Set([...(existing.aliases ?? []), ...pin.names])]
      else trackedByDomain.set(pin.domain, { domain: pin.domain, aliases: [...pin.names] })
    }
    const tracked = [...trackedByDomain.values()]
    const pooledPins = selectLandscapePinnedIdentities(
      advanced,
      storedTracked.map(row => ({
        domain: row.domain,
        label: row.domain,
        labelSource: 'domain' as const,
        aliases: [...row.aliases],
      })),
      advanced ? marketNames : new Map(),
    )
    const identitiesByRun = new Map<string, Array<{ domain: string; aliases: string[] }>>()
    const scopedAnswers = answers.map(answer => {
      let identities = identitiesByRun.get(answer.runId)
      if (!identities) {
        const byDomain = new Map<string, { domain: string; aliases: string[] }>()
        // Current pins reinterpret the selected history. Frozen pins add only
        // the names available in this run's selected market or pooled scope.
        // Use the same union as the landscape, including aliases on a domain
        // already present in the current pin set.
        for (const pin of [...pooledPins, ...(advanced?.runScopes.get(answer.runId)?.competitors ?? [])]) {
          const domain = normalizeCompetitorDomain(pin.domain)
          const existing = byDomain.get(domain)
          const aliases = [
            ...(existing?.aliases ?? []),
            ...(pin.labelSource === 'domain' ? [] : [pin.label]),
            ...pin.aliases,
          ]
          byDomain.set(domain, { domain, aliases: [...new Set(aliases)] })
        }
        identities = [...byDomain.values()]
        identitiesByRun.set(answer.runId, identities)
      }
      return { ...answer, citedUrls: answer.sourceUrls, competitors: identities }
    })
    const claimed = claimedCompetitorAdds(
      stored,
      scopedAnswers.flatMap(answer => [...answer.citedDomains, ...(answer.citedUrls ?? [])]),
      competitorAliasProjectIdentity(project),
      pins,
    )
    const classifications = new Map<string, CompetitorLandscapeSurfaceClass>()
    for (const row of app.db.select({ domain: domainClassifications.domain, type: domainClassifications.competitorType })
      .from(domainClassifications).where(eq(domainClassifications.projectId, project.id)).all()) {
      const domain = hostOf(row.domain)
      if (!domain) continue
      const surfaceClass = surfaceClassFromCompetitorType(row.type)
      classifications.set(domain, surfaceClass === 'own' ? 'unknown' : surfaceClass ?? 'unknown')
    }
    const built = await buildCompetitorSuggestions({
      project: { domain: project.canonicalDomain, label: project.displayName ?? project.name, domains: project.ownedDomains, ownedUrlPrefixes: project.ownedUrlPrefixes },
      answers: scopedAnswers,
      minAnswers,
      ...(!advanced ? { mentionRanking: { limit, ownNames: effectiveBrandNames(project) } } : {}),
      classifications,
      tracked,
      claimedCompetitorAdds: new Set(claimed.keys()),
      marketKeys: new Map(pins.map(pin => [pin.domain, pin.markets] as const)),
    })
    const candidates = built.candidates.sort((left, right) => (
      (left.status === CompetitorSuggestionStatuses.suggested ? 0 : left.status === CompetitorSuggestionStatuses.tracked ? 1 : 2)
      - (right.status === CompetitorSuggestionStatuses.suggested ? 0 : right.status === CompetitorSuggestionStatuses.tracked ? 1 : 2)
      || right.namingAnswers - left.namingAnswers
      || left.domain.localeCompare(right.domain)
    ))
    const excludedCounts: Record<string, number> = {}
    for (const candidate of candidates) if (candidate.reason) excludedCounts[candidate.reason] = (excludedCounts[candidate.reason] ?? 0) + 1
    let mentionTotals: CompetitorSuggestionsResponse['mentionTotals']
    if (built.competitorMentions !== undefined && built.competitorCount !== undefined) {
      // Match the landscape's current brand identity, including wrong-subject
      // exclusions, even if a project was renamed after an answer was saved.
      const inputs = buildMentionShareInputs({
        project,
        competitors: [],
        snapshots: answers.map(row => ({ ...row, answerText: mentionRankingAnswerBody(row.answerText) })),
        queryTextById: population.queryTextById,
      })
      const projectMentions = inputs.snapshots.filter(row => row.answerText?.trim() && row.projectMentioned).length
      mentionTotals = {
        projectMentions,
        totalMentions: projectMentions + built.competitorMentions,
        competitorCount: built.competitorCount,
      }
    }
    // Names go on last. Which companies count, and their order, never depend on what a page calls them.
    const competitorNames = readCompetitorNames(app.db, project.id)
    const trackedDomains = new Set(tracked.map(row => normalizeCompetitorDomain(row.domain)))
    const mostMentioned = built.mostMentioned?.map(row => (
      row.domain && (trackedDomains.has(row.domain) || repeatsAddress(row.domain, row.name)) ? { ...row, name: competitorNames.of(row.domain) } : row
    ))
    const response: CompetitorSuggestionsResponse = {
      project: project.name,
      window,
      scope: advanced?.kind === 'group'
        ? { kind: 'group', groupKey: advanced.groupKey! }
        : advanced?.kind === 'all-markets' ? { kind: 'all-markets' } : { kind: 'project' },
      filters: { queryClass, groupKey: filters.groupKey ?? null, limit, minAnswers },
      thresholds: { minAnswers },
      candidates: candidates.slice(0, limit).map(row => ({ ...row, label: competitorNames.of(row.domain) })),
      candidatesTotal: candidates.length,
      ...(mostMentioned && mentionTotals ? { mostMentioned, mentionTotals } : {}),
      excludedCounts,
      unresolvedNames: built.unresolvedNames,
      evidence: {
        answeredResults: built.answeredResults,
        sourceResults: built.sourceResults,
        excludedProbeResults,
        excludedNonCompletedResults,
      },
      runCount: new Set(answers.map(answer => answer.runId)).size,
      runIds: [...new Set(answers.map(answer => answer.runId))],
      countUnits: COMPETITOR_SUGGESTION_COUNT_UNITS,
      truncated: candidates.length > limit,
    }
    return response
  })
}
