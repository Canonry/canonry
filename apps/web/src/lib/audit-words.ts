/**
 * Plain-English labels for `@canonry/agent-readiness` factor IDs and scan names
 * (map-3.json AR-5). Technical scan names remain available on hover.
 */
export const FACTOR_PLAIN_NAMES: Readonly<Record<string, string | undefined>> = {
  'agent-skill-exposure': 'Skills for AI agents',
  'ai-access-files': 'llms.txt and sitemap',
  'ai-crawler-access': 'AI crawlers let in',
  citations: 'Links to sources',
  'content-depth': 'Enough detail',
  'content-extractability': 'Text AI can read',
  'content-freshness': 'Recently updated',
  'definition-blocks': 'Says what it is',
  'eeat-signals': 'Author and expertise',
  'entity-consistency': 'One name everywhere',
  'faq-content': 'FAQ section',
  'geographic-signals': 'City and service area',
  lighthouse: 'Speed and accessibility',
  'named-entities': 'Names of things',
  'schema-completeness': 'Complete structured data',
  'schema-validity': 'Valid structured data',
  'snippet-eligibility': 'Quotable answers',
  'structured-data': 'Structured data',
  'technical-seo': 'Technical SEO',
}

const SCAN_NAME_TO_PLAIN: Readonly<Record<string, string | undefined>> = {
  'Agent Skill Exposure': 'Skills for AI agents',
  'AI Access Files (llms.txt, sitemap)': 'llms.txt and sitemap',
  'AI Crawler Access': 'AI crawlers let in',
  'Citations & Authority Signals': 'Links to sources',
  'Content Depth': 'Enough detail',
  'Content Extractability': 'Text AI can read',
  'Content Freshness': 'Recently updated',
  'Definition Blocks': 'Says what it is',
  'E-E-A-T Signals': 'Author and expertise',
  'Entity Consistency': 'One name everywhere',
  'FAQ Content': 'FAQ section',
  'Geographic Signals': 'City and service area',
  'Lighthouse (Performance/A11y/Best Practices)': 'Speed and accessibility',
  'Named Entities': 'Names of things',
  'Schema Completeness': 'Complete structured data',
  'Schema Validity': 'Valid structured data',
  'Snippet Eligibility': 'Quotable answers',
  'Structured Data (JSON-LD)': 'Structured data',
  'Technical SEO': 'Technical SEO',
}

export const UNASSIGNED_FACTOR_PLAIN_NAME = 'Page content'

/**
 * Convert an Agent Readiness factor ID (or technical scan name) into its plain-English
 * label. Unknown keys fall back to `fallbackName` (if supplied) or the key itself;
 * empty keys return `'Page content'`.
 */
export function plainFactorName(factor: string, fallbackName?: string): string {
  const key = factor.trim()
  if (!key) return fallbackName?.trim() || UNASSIGNED_FACTOR_PLAIN_NAME
  return FACTOR_PLAIN_NAMES[key] ?? SCAN_NAME_TO_PLAIN[key] ?? (fallbackName?.trim() || key)
}
