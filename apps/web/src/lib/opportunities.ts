import { ContentActions, QueryClasses, WinnabilityClasses, type ContentAction, type ContentTargetRowDto, type SiteAuditScoreDto } from '@canonry/canonry-contracts'
import { plainFactorName } from './audit-words.js'

/** What a content opportunity asks for, in a column of its own and at the head of a sentence. */
export const CONTENT_ACTION_WORDS: Record<ContentAction, { short: string; lead: (query: string) => string }> = {
  [ContentActions.create]: { short: 'Write a page', lead: query => `Write a page for “${query}”` },
  [ContentActions.expand]: { short: 'Add to your page', lead: query => `Say more about “${query}” on your page` },
  [ContentActions.refresh]: { short: 'Bring it up to date', lead: query => `Update your page for “${query}”` },
  [ContentActions['add-schema']]: { short: 'Add structured data', lead: query => `Add structured data for “${query}”` },
}

/** "3 of 15 recent answers cite you. 9 cite Everlast." Says only what was counted. */
export function contentTargetEvidence(target: ContentTargetRowDto): string {
  const { citationAnswers: answers, mostCitedCompetitor: rival } = target
  return [
    answers && (answers.citing === 0
      ? `None of ${answers.checked.toLocaleString('en-US')} recent answers cites you.`
      : `${answers.citing.toLocaleString('en-US')} of ${answers.checked.toLocaleString('en-US')} recent answers cite you.`),
    rival && `${rival.answers.toLocaleString('en-US')} ${rival.answers === 1 ? 'cites' : 'cite'} ${rival.name ?? rival.domain}.`,
  ].filter(Boolean).join(' ')
}

/**
 * The one to start with: a general query that some answers still leave the site out of. The
 * API's order decides among those. A ceded query is no lead.
 */
export function leadingTarget(targets: readonly ContentTargetRowDto[]): ContentTargetRowDto | undefined {
  return targets.find(({ citationAnswers: answers, queryClass, winnabilityClass }) => winnabilityClass === WinnabilityClasses.ownable
    && queryClass !== QueryClasses.branded && (!answers || answers.citing < answers.checked))
}

/** Why the list suggests it. The page match reads only Search Console queries and article pages, so it says so. */
export function contentTargetReasons(target: ContentTargetRowDto): string[] {
  const reasons = [contentTargetEvidence(target)]
  if (!target.ourBestPage) reasons.push('No page of yours was matched to it. Only Search Console queries and your guide and blog pages are checked, so look for a service page before you write a new one.')
  if (target.winnabilityClass === WinnabilityClasses.ceded) {
    reasons.push('Directories or news sites get most of the citations, so a page of your own is unlikely to take the place.')
  }
  return reasons.filter(Boolean)
}

export interface ReadinessFix {
  factorId: string
  name: string
  /** What the scan recommends. Null when it gave no recommendation for the whole site. */
  action: string | null
  /** Audited pages below a pass. Null when the scan did not count them. */
  pages: number | null
  pagesAudited: number
  points: number | null
}

/** The checks that still cost points, the ones worth the most first. A scan without points keeps its own order, by pages. */
export function readinessFixes(score: SiteAuditScoreDto): ReadinessFix[] {
  const pages = new Map(score.affectedPageRanking?.items.map(item => [item.factorId, item.pagesBelowPass]))
  const advice = new Map(score.crossCuttingIssues.map(issue => [issue.factorId, issue.topRecommendations[0]]))
  return score.factors
    .map(factor => ({
      factorId: factor.id,
      name: plainFactorName(factor.id, factor.name),
      action: advice.get(factor.id) ?? null,
      pages: pages.get(factor.id) ?? null,
      pagesAudited: score.pagesAudited,
      points: factor.potentialPoints ?? null,
    }))
    .filter(fix => (fix.points ?? 1) > 0 && fix.pages !== 0)
    .sort((a, b) => (b.points ?? -1) - (a.points ?? -1) || (b.pages ?? 0) - (a.pages ?? 0) || a.name.localeCompare(b.name))
}
