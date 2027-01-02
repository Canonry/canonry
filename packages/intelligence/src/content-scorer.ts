/**
 * Pure scorer for the content recommendation engine.
 *
 * Additive two-branch formula so zero-GSC `create` opportunities still rank
 * (multiplicative formulas collapse to 0 here, silencing the very gaps the
 * engine should surface most loudly):
 *
 *   score = (demand_score + competitor_score) * absence * gapSeverity
 *
 *   demand_score      = log(gscImpressions + 1) * (1 + aiReferralFactor)
 *   competitor_score  = log(competitorCount + 1) * recentMissRate * citationCount
 *   absence           = 1 - ourCitedRate
 *   gapSeverity       = action-typed multiplier (see SEVERITY_BY_ACTION)
 *
 * Every row exposes scoreBreakdown + drivers[] so the recommendation is
 * auditable. No LLM-generated prose; every driver is a derived label.
 */

import { clamp01, formatPercent, type ContentAction, type DemandSource } from '@canonry/canonry-contracts'

export interface ScorerInput {
  // Demand signals
  gscImpressions: number
  aiReferralFactor: number

  // Competitor signals
  competitorCount: number
  citedCompetitorCount: number
  recentMissRate: number
  citationCount: number

  // Our position
  ourCitedRate: number

  // Action context (for gap severity + driver labeling)
  action: ContentAction | null
  hasPage: boolean
  position: number | null
}

export interface ScoreBreakdown {
  demand: number
  competitor: number
  absence: number
  gapSeverity: number
}

export interface ScorerOutput {
  score: number
  scoreBreakdown: ScoreBreakdown
  drivers: string[]
  demandSource: DemandSource
}

const SEVERITY_BY_ACTION: Record<ContentAction, number> = {
  create: 1.0,
  'add-schema': 0.7,
  expand: 0.6,
  refresh: 0.4,
}

export function scoreContentTarget(input: ScorerInput): ScorerOutput {
  const demand = computeDemandComponent(input.gscImpressions, input.aiReferralFactor)
  const competitor = computeCompetitorComponent(
    input.competitorCount,
    input.recentMissRate,
    input.citationCount,
  )
  const absence = clamp01(1 - input.ourCitedRate)
  const gapSeverity = input.action ? SEVERITY_BY_ACTION[input.action] : 0

  const score = (demand + competitor) * absence * gapSeverity

  return {
    score,
    scoreBreakdown: { demand, competitor, absence, gapSeverity },
    drivers: buildDrivers(input),
    demandSource: classifyDemandSource(input.gscImpressions, input.competitorCount),
  }
}

function computeDemandComponent(gscImpressions: number, aiReferralFactor: number): number {
  const logImpressions = Math.log(Math.max(gscImpressions, 0) + 1)
  const aiBoost = 1 + Math.max(aiReferralFactor, 0)
  return logImpressions * aiBoost
}

function computeCompetitorComponent(
  competitorCount: number,
  recentMissRate: number,
  citationCount: number,
): number {
  if (competitorCount <= 0) return 0
  const logCompetitors = Math.log(competitorCount + 1)
  return logCompetitors * clamp01(recentMissRate) * Math.max(citationCount, 0)
}

function classifyDemandSource(gscImpressions: number, competitorCount: number): DemandSource {
  const hasGsc = gscImpressions > 0
  const hasCompetitor = competitorCount > 0
  if (hasGsc && hasCompetitor) return 'both'
  if (hasCompetitor) return 'competitor-evidence'
  return 'gsc'
}

function buildDrivers(input: ScorerInput): string[] {
  const drivers: string[] = []

  if (input.citedCompetitorCount > 0) {
    const noun = input.citedCompetitorCount === 1 ? 'competitor' : 'competitors'
    drivers.push(`${input.citedCompetitorCount} ${noun} cited`)
  }
  const mentionOnly = input.competitorCount - input.citedCompetitorCount
  if (mentionOnly > 0) {
    const noun = mentionOnly === 1 ? 'competitor' : 'competitors'
    drivers.push(`${mentionOnly} ${noun} mentioned only`)
  }

  if (input.gscImpressions > 0) {
    drivers.push(`${formatImpressions(input.gscImpressions)} GSC impressions`)
  }

  if (input.recentMissRate >= 0.5 && input.competitorCount > 0) {
    drivers.push(`missed in ${formatPercent(clamp01(input.recentMissRate))} of measured answers`)
  }

  if (input.action === 'create' && !input.hasPage) {
    drivers.push('no existing page')
  }

  if (input.position !== null) {
    // GSC positions are averaged across impressions, so float values are
    // legitimate — but `#59.666666666666664` reads as a debug artifact in
    // client-facing copy. Round to integer for display.
    const positionDisplay = Math.round(input.position)
    if (input.position > 30) {
      drivers.push(`page ranks #${positionDisplay} (effectively invisible)`)
    } else if (input.position > 10) {
      drivers.push(`page ranks #${positionDisplay}`)
    }
  }

  if (input.action === 'add-schema') {
    drivers.push('cited by LLMs but lacks structured data')
  }

  return drivers
}

function formatImpressions(impressions: number): string {
  if (impressions >= 1000) {
    return `${Math.round(impressions / 100) / 10}k`
  }
  return String(impressions)
}
