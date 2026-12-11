import { z } from 'zod'
import { findOwnedUrlPrefix, hostMatchesAnyDomain, hostMatchesDomain, hostOf } from './url-normalize.js'

export const sourceCategorySchema = z.enum([
  'own',
  'competitor',
  'directory',
  'social',
  'forum',
  'news',
  'reference',
  'blog',
  'ecommerce',
  'video',
  'academic',
  'other',
])
export type SourceCategory = z.infer<typeof sourceCategorySchema>
export const SourceCategories = sourceCategorySchema.enum

export interface SourceCategoryRule {
  pattern: string
  category: SourceCategory
  label: string
}

export const SOURCE_CATEGORY_RULES: SourceCategoryRule[] = [
  // Directories, marketplaces & review platforms — generic across industries.
  // Industry-specific directories (NRCA, GAF, etc.) intentionally omitted;
  // they would slip past for the next vertical and create maintenance churn.
  { pattern: 'yelp.com', category: 'directory', label: 'Yelp' },
  { pattern: 'angi.com', category: 'directory', label: 'Angi' },
  { pattern: 'angieslist.com', category: 'directory', label: 'Angi' },
  { pattern: 'homeadvisor.com', category: 'directory', label: 'HomeAdvisor' },
  { pattern: 'bbb.org', category: 'directory', label: 'Better Business Bureau' },
  { pattern: 'trustpilot.com', category: 'directory', label: 'Trustpilot' },
  { pattern: 'houzz.com', category: 'directory', label: 'Houzz' },
  { pattern: 'thumbtack.com', category: 'directory', label: 'Thumbtack' },
  { pattern: 'nextdoor.com', category: 'directory', label: 'Nextdoor' },
  { pattern: 'yellowpages.com', category: 'directory', label: 'Yellow Pages' },
  { pattern: 'manta.com', category: 'directory', label: 'Manta' },
  { pattern: 'foursquare.com', category: 'directory', label: 'Foursquare' },
  { pattern: 'g2.com', category: 'directory', label: 'G2' },
  { pattern: 'capterra.com', category: 'directory', label: 'Capterra' },
  { pattern: 'getapp.com', category: 'directory', label: 'GetApp' },
  { pattern: 'softwareadvice.com', category: 'directory', label: 'Software Advice' },
  { pattern: 'trustradius.com', category: 'directory', label: 'TrustRadius' },
  { pattern: 'producthunt.com', category: 'directory', label: 'Product Hunt' },
  { pattern: 'glassdoor.com', category: 'directory', label: 'Glassdoor' },
  { pattern: 'indeed.com', category: 'directory', label: 'Indeed' },
  // Major GLOBAL travel / lodging / dining aggregators (OTAs). Included
  // because — unlike niche per-vertical directories (NRCA, GAF) which are
  // deliberately omitted — these are top-tier cross-business marketplaces in
  // the same class as Yelp/Angi, and AEO for hospitality routinely competes
  // against them. They classify as `ota-aggregator` surfaces (see #675).
  { pattern: 'tripadvisor.com', category: 'directory', label: 'Tripadvisor' },
  { pattern: 'booking.com', category: 'directory', label: 'Booking.com' },
  { pattern: 'expedia.com', category: 'directory', label: 'Expedia' },
  { pattern: 'hotels.com', category: 'directory', label: 'Hotels.com' },
  { pattern: 'agoda.com', category: 'directory', label: 'Agoda' },
  { pattern: 'kayak.com', category: 'directory', label: 'Kayak' },
  { pattern: 'trivago.com', category: 'directory', label: 'Trivago' },
  { pattern: 'airbnb.com', category: 'directory', label: 'Airbnb' },
  { pattern: 'vrbo.com', category: 'directory', label: 'Vrbo' },
  { pattern: 'opentable.com', category: 'directory', label: 'OpenTable' },

  // Forums
  { pattern: 'reddit.com', category: 'forum', label: 'Reddit' },
  { pattern: 'quora.com', category: 'forum', label: 'Quora' },
  { pattern: 'stackexchange.com', category: 'forum', label: 'Stack Exchange' },
  { pattern: 'stackoverflow.com', category: 'forum', label: 'Stack Overflow' },
  { pattern: 'discourse.org', category: 'forum', label: 'Discourse' },

  // Social
  { pattern: 'linkedin.com', category: 'social', label: 'LinkedIn' },
  { pattern: 'twitter.com', category: 'social', label: 'X (Twitter)' },
  { pattern: 'x.com', category: 'social', label: 'X (Twitter)' },
  { pattern: 'facebook.com', category: 'social', label: 'Facebook' },
  { pattern: 'instagram.com', category: 'social', label: 'Instagram' },
  { pattern: 'threads.net', category: 'social', label: 'Threads' },
  { pattern: 'pinterest.com', category: 'social', label: 'Pinterest' },
  { pattern: 'tiktok.com', category: 'social', label: 'TikTok' },
  { pattern: 'lemon8-app.com', category: 'social', label: 'Lemon8' },

  // Video
  { pattern: 'youtube.com', category: 'video', label: 'YouTube' },
  { pattern: 'youtu.be', category: 'video', label: 'YouTube' },
  { pattern: 'vimeo.com', category: 'video', label: 'Vimeo' },

  // News
  { pattern: 'nytimes.com', category: 'news', label: 'NY Times' },
  { pattern: 'bbc.com', category: 'news', label: 'BBC' },
  { pattern: 'bbc.co.uk', category: 'news', label: 'BBC' },
  { pattern: 'cnn.com', category: 'news', label: 'CNN' },
  { pattern: 'reuters.com', category: 'news', label: 'Reuters' },
  { pattern: 'apnews.com', category: 'news', label: 'AP News' },
  { pattern: 'theguardian.com', category: 'news', label: 'The Guardian' },
  { pattern: 'washingtonpost.com', category: 'news', label: 'Washington Post' },
  { pattern: 'wsj.com', category: 'news', label: 'WSJ' },
  { pattern: 'forbes.com', category: 'news', label: 'Forbes' },
  { pattern: 'techcrunch.com', category: 'news', label: 'TechCrunch' },
  { pattern: 'theverge.com', category: 'news', label: 'The Verge' },
  { pattern: 'wired.com', category: 'news', label: 'Wired' },
  { pattern: 'arstechnica.com', category: 'news', label: 'Ars Technica' },

  // Reference
  { pattern: 'wikipedia.org', category: 'reference', label: 'Wikipedia' },
  { pattern: 'wikimedia.org', category: 'reference', label: 'Wikimedia' },
  { pattern: 'britannica.com', category: 'reference', label: 'Britannica' },
  { pattern: 'merriam-webster.com', category: 'reference', label: 'Merriam-Webster' },

  // Blog / Content platforms
  { pattern: 'medium.com', category: 'blog', label: 'Medium' },
  { pattern: 'substack.com', category: 'blog', label: 'Substack' },
  { pattern: 'dev.to', category: 'blog', label: 'DEV Community' },
  { pattern: 'hashnode.dev', category: 'blog', label: 'Hashnode' },
  { pattern: 'wordpress.com', category: 'blog', label: 'WordPress' },
  { pattern: 'blogger.com', category: 'blog', label: 'Blogger' },
  { pattern: 'hubspot.com', category: 'blog', label: 'HubSpot' },

  // E-commerce
  { pattern: 'amazon.com', category: 'ecommerce', label: 'Amazon' },
  { pattern: 'amazon.co.uk', category: 'ecommerce', label: 'Amazon UK' },
  { pattern: 'shopify.com', category: 'ecommerce', label: 'Shopify' },
  { pattern: 'ebay.com', category: 'ecommerce', label: 'eBay' },

  // Academic
  { pattern: 'scholar.google.com', category: 'academic', label: 'Google Scholar' },
  { pattern: 'arxiv.org', category: 'academic', label: 'arXiv' },
  { pattern: 'pubmed.ncbi.nlm.nih.gov', category: 'academic', label: 'PubMed' },
  { pattern: 'researchgate.net', category: 'academic', label: 'ResearchGate' },
  { pattern: '.edu', category: 'academic', label: 'Academic (.edu)' },
]

const CATEGORY_LABELS: Record<SourceCategory, string> = {
  own: 'Your pages',
  competitor: 'Tracked competitors',
  directory: 'Directories & review sites',
  social: 'Social Media',
  forum: 'Forums & Q&A',
  news: 'News & Media',
  reference: 'Reference',
  blog: 'Blogs & Content',
  ecommerce: 'E-commerce',
  video: 'Video',
  academic: 'Academic',
  other: 'Independent sites',
}

/** A shared host may supply both the project's own pages and unrelated pages in one answer. */
export function ownedUrlEvidenceByHost(urls: readonly string[], prefixes: readonly string[]) {
  const evidence = new Map<string, { owned: boolean; external: boolean }>()
  if (prefixes.length === 0) return evidence
  for (const url of urls) {
    if (typeof url !== 'string') continue
    const host = hostOf(url)
    if (!host) continue
    const row = evidence.get(host) ?? { owned: false, external: false }
    if (findOwnedUrlPrefix(url, prefixes)) row.owned = true
    else row.external = true
    evidence.set(host, row)
  }
  return evidence
}

/** Omit the bare host echoed for an owned page unless the answer also cites a sibling. */
export function externalCitedDomains(
  domains: readonly string[],
  urls: readonly string[],
  prefixes: readonly string[],
): string[] {
  const evidence = ownedUrlEvidenceByHost(urls, prefixes)
  return domains.filter(domain => {
    const pages = evidence.get(hostOf(domain) ?? '')
    return !pages?.owned || pages.external
  })
}

/** Keep raw source lists intact and filter only the inputs to competitor metrics. */
export function externalCitationEvidence<T extends { uri: string }>(
  snapshot: { citedDomains: string[]; citedUrls?: readonly string[] | null },
  groundingSources: T[],
  prefixes: readonly string[],
) {
  if (!prefixes.length) return { citedDomains: snapshot.citedDomains, groundingSources }
  const urls = [...(snapshot.citedUrls ?? []), ...groundingSources.map(source => source.uri)]
  return {
    citedDomains: externalCitedDomains(snapshot.citedDomains, urls, prefixes),
    groundingSources: groundingSources.filter(source => !findOwnedUrlPrefix(source.uri, prefixes)),
  }
}

export function categorizeSource(
  uri: string,
  project?: { domains: readonly string[]; ownedUrlPrefixes: readonly string[] },
): { category: SourceCategory; label: string; domain: string } {
  const domain = hostOf(uri) ?? uri.trim().toLowerCase()

  if (project && (hostMatchesAnyDomain(domain, project.domains) || findOwnedUrlPrefix(uri, project.ownedUrlPrefixes))) {
    return { category: SourceCategories.own, label: CATEGORY_LABELS.own, domain }
  }

  const domainLower = domain.toLowerCase()

  for (const rule of SOURCE_CATEGORY_RULES) {
    if (
      (!rule.pattern.startsWith('.') && hostMatchesDomain(domainLower, rule.pattern)) ||
      (rule.pattern.startsWith('.') && domainLower.endsWith(rule.pattern))
    ) {
      return { category: rule.category, label: rule.label, domain }
    }
  }

  return { category: 'other', label: CATEGORY_LABELS.other, domain }
}

/**
 * Consumer listing marketplaces: sites that list many providers' inventory,
 * such as rentals and homes. An answer that cites or names one is pointing at a
 * marketplace, never at a competitor.
 *
 * Deliberately NOT in `SOURCE_CATEGORY_RULES`: that table relabels sources in
 * every sources view, where these stay listed as-is. This list only keeps them
 * out of competitor extraction.
 */
export const LISTING_MARKETPLACE_DOMAINS: readonly string[] = [
  'apartmentfinder.com',
  'apartmentguide.com',
  'apartmenthomeliving.com',
  'apartmentlist.com',
  'apartmentratings.com',
  'apartments.com',
  'craigslist.org',
  'forrent.com',
  'homes.com',
  'hotpads.com',
  'padmapper.com',
  'realtor.com',
  'redfin.com',
  'rent.com',
  'rentable.co',
  'rentals.com',
  'rentcafe.com',
  'student.com',
  'trulia.com',
  'zillow.com',
  'zumper.com',
]

/**
 * Whether a cited source is a listing marketplace, which an answer points to as
 * a place to search, never as a rival brand. Narrow on purpose: a directory,
 * an OTA, a publisher or a marketplace platform IS a real competitor in some
 * vertical (Booking.com for a hotel, Shopify for a commerce platform), so only
 * this list is ruled out. A tracked competitor is always a competitor; callers
 * pass those separately.
 */
export function isListingMarketplace(domainOrUri: string): boolean {
  const domain = hostOf(domainOrUri) ?? domainOrUri.trim().toLowerCase()
  return LISTING_MARKETPLACE_DOMAINS.some(marketplace => hostMatchesDomain(domain, marketplace))
}

export function categoryLabel(category: SourceCategory): string {
  return CATEGORY_LABELS[category]
}
