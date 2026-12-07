import { CANONRY_COMMUNITY_LINKS, compareSemver, isStrictSemver } from '@canonry/canonry-contracts'

interface ReleaseHighlight {
  title?: string
  text: string
  /** Optional scannable bullet points rendered beneath `text`. */
  bullets?: readonly string[]
  /** A terminal command shown on its own line, never inside `text`. */
  command?: string
  action?: { label: string; href: string; icon: 'Discord' }
}

/** Who is reading. A release shows only the highlights this reader can act on. */
export interface ReleaseAudience {
  /**
   * Community and guide links are allowed (`dashboard.showResourceLinks`). Hosted
   * dashboards keep the release invitation even though their footer hides
   * community links (#1546, `app-public-demo.test.tsx`).
   */
  showResourceLinks: boolean
  /** A hosted engine dashboard (`dashboard.whatsNewOnly`): customer highlights only, no CLI or self-hosting steps. */
  whatsNewOnly: boolean
  /** The signed-in viewer has general write authority. */
  canWrite: boolean
  /** The operator lets the dashboard point to product feedback (`dashboard.showFeedback`). */
  showFeedback: boolean
}

const SELF_HOSTED_OPERATOR: ReleaseAudience = { showResourceLinks: true, whatsNewOnly: false, canWrite: true, showFeedback: true }

export interface ReleaseNotes {
  version: string
  highlights: ReleaseHighlight[]
}

// Stable, user-facing releases, newest first. The badge only features minor and major releases.
const releases: { version: string; highlights: (audience: ReleaseAudience) => ReleaseHighlight[] }[] = [
  {
    version: '7.140.0',
    // Saving a key and sending pages need write authority. Hosted dashboards
    // show customer highlights only, and submitting pages is an operator task.
    highlights: ({ whatsNewOnly, canWrite }) => whatsNewOnly || !canWrite ? [] : [{
      title: 'Submit new and changed pages through IndexNow',
      text: 'Tell Bing and the other search engines that use IndexNow about new and changed pages from your AI agent or terminal.',
      bullets: [
        'Send named pages, the whole sitemap, or only the sitemap pages changed since a date.',
        'Canonry checks the site\'s key file first, and a dry run shows what would be sent.',
        'Every request is recorded with its time, page count and IndexNow\'s answer.',
      ],
      command: 'canonry indexnow submit <project> --sitemap --since <date> --dry-run',
    }],
  },
  {
    version: '7.139.0',
    // Every audience gets faster relevance-ranked search across project evidence;
    // write-authorized operators also get Aero note/conversation recall, and
    // self-hosted dashboards include the CLI command.
    highlights: ({ whatsNewOnly, canWrite }) => [{
      title: 'Faster full-text search across project evidence',
      text: whatsNewOnly
        ? 'Search stored answers, insights, research, social mentions, and reviews by relevance through your connected AI agent.'
        : 'Search stored answers, insights, research, social mentions, and reviews by relevance from your AI agent or terminal.',
      bullets: [
        'Supports multi-word queries, word stemming, accents, and quoted phrases with much faster lookups on large histories.',
        'Filter by Property, market, provider, or branded vs non-brand query class with per-Property citation status.',
        ...(canWrite ? ['Aero can search saved notes and past conversations by relevance while keeping them separate from project search.'] : []),
      ],
      ...(!whatsNewOnly ? { command: 'canonry search <project> "<query>" --kinds all' } : {}),
    }],
  },
  {
    version: '7.135.0',
    // Every dashboard shows Activity and SEO, hosted and read-only views included.
    highlights: () => [{
      title: 'Activity: sticky date bar and Landing pages',
      text: 'Keep date controls visible while scrolling and inspect where page activity came from.',
      bullets: [
        'Date bar stays pinned as you scroll (7d, 30d, 90d, 180d).',
        'Top landing pages is now Landing pages with 4 tabs: All traffic, AI visitors, Google organic search, and AI crawlers.',
        'Click a channel total to jump to its pages, or expand a page to see its traffic sources.',
      ],
    }, {
      title: 'SEO: clearer rank progress and query views',
      text: 'Read Google rank progress and saved searches without confusing them with AI Visibility queries.',
      bullets: [
        'Overview groups rank distribution, saved searches, and search gaps together.',
        'Filter Searches you rank for by position band, search text, or landing page.',
        'Saved searches that match your AI Visibility tracked queries are marked AI Visibility.',
      ],
    }],
  },
  {
    version: '7.128.0',
    highlights: ({ whatsNewOnly, canWrite }) => whatsNewOnly || !canWrite ? [] : [{
      title: 'Sign in with a one-time setup link',
      text: 'When you first start Canonry on your computer, open the link printed in your terminal to sign in without creating a dashboard password.',
      command: 'canonry serve',
    }],
  },
  {
    version: '7.126.0',
    highlights: () => [{
      title: 'See why an Agent Readiness audit scan stopped',
      text: 'Open a failed or partial scan to see what the crawler observed and what you can check next.',
    }],
  },
  {
    version: '7.123.0',
    // Every dashboard shows Overview, hosted ones included.
    highlights: () => [{
      title: 'Overview shows gains too',
      text: 'What changed now counts the queries that gained a mention or citation beside the ones that lost one, and names the projects that held steady. Activity lists only jobs that failed, were stopped or are still running.',
    }],
  },
  {
    version: '7.122.0',
    // Sending feedback needs write authority, and an operator who hid feedback
    // (`dashboard.showFeedback: false`) gets no pointer to it. A hosted
    // customer has no CLI but can still ask a connected agent (`canonry_feedback`).
    highlights: ({ whatsNewOnly, canWrite, showFeedback }) => !canWrite || !showFeedback ? [] : [whatsNewOnly ? {
      title: 'Send feedback from your agent',
      text: 'Ask your AI agent to send feedback to the Canonry team. It replaces the Feedback button, and API keys are removed before anything is sent.',
    } : {
      title: 'Send feedback from your agent',
      text: 'Ask your AI agent to send feedback to the Canonry team, or run this in a terminal. It replaces the Feedback button, and API keys are removed before anything is sent.',
      command: 'canonry feedback "what happened"',
    }],
  },
  {
    version: '7.117.0',
    highlights: ({ showResourceLinks }) => showResourceLinks ? [{
      title: 'Canonry on Discord',
      text: 'Meet other Canonry users, get help, and share what you’re building.',
      action: { label: 'Join our Discord', href: CANONRY_COMMUNITY_LINKS.discord, icon: 'Discord' },
    }] : [],
  },
]

export function validBuildVersion(version: unknown): version is string {
  if (typeof version !== 'string' || !isStrictSemver(version)) return false
  const prerelease = /^[^-+]+-([^+]+)/.exec(version)?.[1]
  return !prerelease?.split('.').some(part => /^0\d+$/.test(part))
}

/** Only stable release boundaries matter to the catalog. Prereleases of the same core share a boundary. */
export function compareReleaseBoundaries(left: string, right: string): number {
  const core = compareSemver(left, right)
  if (core) return core
  const beforeStable = (version: string) => /^[^+]+-/.test(version)
  return Number(beforeStable(right)) - Number(beforeStable(left))
}

export function availableReleaseNotes(current: string, audience: ReleaseAudience = SELF_HOSTED_OPERATOR): ReleaseNotes[] {
  if (!validBuildVersion(current)) return []
  return releases.flatMap(({ version, highlights }) => {
    if (!/^\d+\.\d+\.0$/.test(version) || compareReleaseBoundaries(current, version) < 0) return []
    const visible = highlights(audience)
    return visible.length ? [{ version, highlights: visible }] : []
  })
}

/** Case-insensitive search across release highlights (and version labels unless hidden in hosted mode). */
export function filterReleaseNotes(
  items: readonly ReleaseNotes[],
  query: string,
  options: { includeVersion?: boolean } = {},
): ReleaseNotes[] {
  const needle = query.trim().toLowerCase()
  if (!needle) return [...items]
  const includeVersion = options.includeVersion !== false
  return items.filter(release => {
    if (includeVersion && (`v${release.version}`).toLowerCase().includes(needle)) return true
    return release.highlights.some(highlight =>
      (highlight.title?.toLowerCase().includes(needle) ?? false)
      || highlight.text.toLowerCase().includes(needle)
      || (highlight.bullets?.some(bullet => bullet.toLowerCase().includes(needle)) ?? false)
      || (highlight.command?.toLowerCase().includes(needle) ?? false),
    )
  })
}
