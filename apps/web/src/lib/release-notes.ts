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
    version: '8.0.0',
    highlights: ({ canWrite, whatsNewOnly }) => [{
      title: 'Find a project and compare results',
      text: 'Overview shows project trends and the latest mention and citation rates side by side for non-brand queries.',
      bullets: [
        'Overview also shows each project’s visits, and how often its site appeared in Google, AI answers included: choose Visits or Impressions.',
        'Open project reports from the sidebar or the menu on your phone.',
        'Activity has Visitors, Pages and Social reports. When Amplitude is connected too, choose the source at the top. Each keeps its own units.',
        'In Activity → Social, see the visits each platform sends, ads included.',
        'In Search engines, choose a Google or Bing report and filter its results. AI performance is open to everyone who can see the project: which pages, countries and devices bring clicks from Google’s AI answers.',
        'In AI Visibility, pick Mentioned, Cited or Share of voice to chart it beside the brands and AI engines. Competitors has its own page.',
        'Runs shows every project’s latest check, its answers and its schedule. Open a project there for its past checks.',
        'Backlinks shows a Domain authority score from 0 to 100, worked out from Common Crawl’s public link data.',
        'SEO opens with your totals, where you rank, and short lists: your top searches and how they moved, your best pages, and competitors on Google. Switch the source at the top.',
        'Opportunities lists what to do next: queries where AI answers could cite you more often, searches just off Google’s first page, and fixes for your site. Find it under More reports.',
        'Agent Readiness starts with the fixes that could add the most points.',
        'AI Visibility shows the favorable share of what AI answers say about you, and quotes what they criticize, when sentiment is on.',
        'Where available, open Ask Aero from a project to discuss the report. On wide screens, the report stays beside the conversation.',
        ...(canWrite ? ['Open Queries → Tracked to edit a query and review changes before confirming.', 'Advanced measurement setup takes four steps: tick your sitemap’s folders, group the Properties, assign queries and publish.', 'Connect Google Analytics 4 or Amplitude in Project settings → Connections.', 'Have your own agent change a setting: choose Copy prompt on its row in Settings or Project settings.', 'Your agent can read, add, edit and delete team notes. A new note stays with your team unless you ask to show it to your client.'] : []),
        ...(canWrite && !whatsNewOnly ? ['Get Google positions for tracked queries from cloro or DataForSEO, and switch between them in Project settings → Connections. Each source keeps its own history.', 'Add SEO data accounts and set what they may spend in Settings → Data sources.', 'Move an AI engine to another provider with Read through. One DataForSEO or cloro account covers SEO data and AI answers.'] : []),
      ],
    }],
  },
  {
    version: '7.217.0',
    highlights: ({ canWrite, whatsNewOnly }) => canWrite && !whatsNewOnly ? [{
      title: 'Start with all the history Google still has',
      text: 'The first Search Console sync now saves about 16 months, and the first Google Business Profile sync about 18. If you connected earlier, run a full sync once to fill in older Search Console days before Google drops them.',
      command: 'canonry google sync <project> --full',
    }, {
      title: 'Less space for the same history',
      text: 'Canonry now stores Search Console and crawler records more compactly and reuses the space. After your next Agent Readiness audit scan it keeps the links and map of recent scans only. Pages, scores and findings of every scan stay.',
    }] : [],
  },
  {
    version: '7.216.0',
    highlights: ({ canWrite, whatsNewOnly }) => canWrite && !whatsNewOnly ? [{
      title: 'See which pages ChatGPT read but did not cite',
      text: 'From your next run, Canonry also saves every page OpenAI lists for an answer. Find them under retrievedSources in the run details. Pages for older answers cannot be recovered.',
      command: 'canonry run show <run-id> --format json',
    }] : [],
  },
  {
    version: '7.215.0',
    highlights: ({ canWrite, whatsNewOnly }) => canWrite && !whatsNewOnly ? [{
      title: 'Compare Google AI impressions month by month',
      text: 'Canonry now saves your Google AI impressions, per day and per page, and your Discover, News, image and video numbers. It starts with the past months Google still has. It also remembers new and lost Bing links.',
      command: 'canonry google surfaces <project>',
    }] : [],
  },
  {
    version: '7.214.0',
    highlights: ({ canWrite, whatsNewOnly }) => canWrite && !whatsNewOnly ? [{
      title: 'See how your Facebook posts did',
      text: 'Connect a Facebook Page and Canonry keeps the views, clicks, reactions, comments and shares of each post, day by day. Your AI agent can read them too.',
      command: 'cnry social-stats connect --help',
    }] : [],
  },
  {
    version: '7.212.0',
    highlights: ({ canWrite, whatsNewOnly }) => canWrite && !whatsNewOnly ? [{
      title: 'Verify signed bot traffic on Cloudflare',
      text: 'Regenerate and redeploy your Canonry Worker to verify requests from Grok Bot, YouBot and ExaSearchBot.',
      bullets: ['Open Journeys → Agent requests for verified Grok Bot visits.', 'See verified YouBot and ExaSearchBot crawls in Server traffic.'],
    }] : [],
  },
  {
    version: '7.211.0',
    highlights: ({ canWrite, whatsNewOnly }) => canWrite && !whatsNewOnly ? [{
      title: 'One click GSC, GA, Bing setup',
      text: 'Sign in to connect Search Console, Google Analytics and Bing, read-only. Other projects can use the same Google account.',
    }, {
      title: 'Easier AI engine setup',
      text: 'See every AI engine in one list, starting with Gemini. DataForSEO is new: one login for ChatGPT, Gemini and Google AI Mode.',
    }, {
      title: 'See what Canonry and your AI agent can do',
      text: 'After setup, a popup shows every feature and five agent prompts to copy. Reopen it from the setup page.',
    }, {
      title: 'No password on your own computer',
      text: 'The dashboard opens right away on the computer that runs Canonry, unless you set a password in Settings.',
    }] : [],
  },
  {
    version: '7.209.0',
    highlights: ({ canWrite, whatsNewOnly }) => canWrite && !whatsNewOnly ? [{
      title: 'Allow changes on your existing MCP connection',
      text: 'If your workspace supports actions, reconnect to the shared gateway, select “Allow changes” and approve both prompts.',
    }] : [],
  },
  {
    version: '7.208.0',
    highlights: ({ canWrite, whatsNewOnly }) => canWrite && !whatsNewOnly ? [{
      title: 'A separate connection for MCP actions',
      text: 'If your workspace enables actions on the managed gateway, add its action address and approve read and write access to make changes with your own permissions.',
    }] : [],
  },
  {
    version: '7.207.0',
    highlights: ({ canWrite, whatsNewOnly }) => canWrite && !whatsNewOnly ? [{
      title: 'Keep checkout and account details out of Vercel traffic',
      text: 'Name the private parts of a Vercel site, such as /checkout, and Canonry stores only that a visit reached them, never the booking or account code in the address.',
      command: 'canonry traffic connect vercel <project> --private-path /checkout',
    }] : [],
  },
  {
    version: '7.206.0',
    highlights: ({ canWrite, whatsNewOnly }) => canWrite && !whatsNewOnly ? [{
      title: 'See the structured data problems Google finds',
      text: 'Google sitemap inspections now keep each rich result problem Google names, such as an invalid date. List them with the pages they affect from the CLI, the API or MCP after the next inspection.',
      command: 'canonry google rich-result-issues <project>',
    }] : [],
  },
  {
    version: '7.205.0',
    highlights: ({ canWrite, whatsNewOnly }) => canWrite && !whatsNewOnly ? [{
      title: 'See when your own site blocks a page from search',
      text: 'Google and Bing sitemap inspections now also read each page’s robots.txt rules, robots meta tag and X-Robots-Tag header. The inspection list shows which one blocks the page, or “?” when it could not be read.',
      command: 'canonry google inspections <project>',
    }] : [],
  },
  {
    version: '7.204.0',
    highlights: ({ canWrite, whatsNewOnly }) => canWrite && !whatsNewOnly ? [{
      title: 'Doctor checks every connected source and schedule',
      text: 'Doctor now also warns when Business Profile, ChatGPT Ads, Google Ads, Tag Manager or web analytics is connected with nothing scheduled to refresh it, and when a calendar schedule can never run.',
      command: 'canonry doctor --project <project>',
    }] : [],
  },
  {
    version: '7.202.0',
    highlights: ({ canWrite, whatsNewOnly }) => canWrite && !whatsNewOnly ? [{
      title: 'Doctor flags data that nothing keeps syncing',
      text: 'Doctor now fails a traffic source with no sync schedule, warns when Search Console, GA4 or Bing has no refresh schedule, and names the command that adds one.',
      command: 'canonry doctor --project <project>',
    }] : [],
  },
  {
    version: '7.201.0',
    highlights: ({ whatsNewOnly }) => [
      {
        title: 'Portfolio figures from finished checks only',
        text: 'Advanced portfolio overview, health and history figures now leave out a check that is still running or stopped early, so a partial check no longer lowers them.',
      },
      ...(whatsNewOnly ? [] : [{
        title: 'Whole numbers for limits and counts',
        text: 'The CLI and API now refuse a value such as 2.5, 2.0 or 10abc for a limit, page size or count instead of rounding or cutting it. Pass a whole number.',
      }]),
    ],
  },
  {
    version: '7.200.0',
    highlights: ({ canWrite }) => [
      ...(canWrite ? [{
        title: 'Separate refresh schedules',
        text: 'In project settings, give GA4, web analytics or another integration its own schedule to run it separately from the combined refresh.',
      }] : []),
      {
        title: 'AI Visibility reports for large portfolios',
        text: 'Results by Group, Property, and competitor load faster when you track many queries.',
      },
    ],
  },
  {
    version: '7.172.0',
    highlights: ({ whatsNewOnly }) => whatsNewOnly ? [] : [{
      title: 'One view for all tracked queries',
      text: 'Embedded dashboards now show all queries together in trends, competitor rankings and engine results. Open a query to see each saved answer.',
    }],
  },
  {
    version: '7.171.0',
    highlights: ({ whatsNewOnly }) => whatsNewOnly ? [] : [{
      title: 'Clearer answers in embedded dashboards',
      text: 'See which engines answered the latest check and compare competitors by their share of mentions. When adding a local query, include the city or service area.',
    }],
  },
  {
    version: '7.170.0',
    highlights: ({ whatsNewOnly }) => whatsNewOnly ? [] : [{
      title: 'Next check in embedded dashboards',
      text: 'Open AI Visibility in a Simple embedded dashboard to see the next scheduled check in your local time.',
    }],
  },
  {
    version: '7.169.0',
    highlights: ({ whatsNewOnly }) => whatsNewOnly ? [] : [{
      title: 'Mention share in embedded dashboards',
      text: 'Simple embedded dashboards now show your brand alongside the most mentioned competitors, with counts and percentages for the selected period.',
    }],
  },
  {
    version: '7.167.0',
    highlights: ({ canWrite, whatsNewOnly }) => canWrite && !whatsNewOnly ? [{
      title: 'Check the name before replying to a Google review',
      text: 'Include the reviewer’s display name in the request. Canonry stops if the name differs at the final check.',
      command: 'canonry gbp reviews reply --help',
    }] : [],
  },
  {
    version: '7.166.0',
    highlights: ({ whatsNewOnly }) => [{
      title: 'Faster startup',
      text: whatsNewOnly
        ? 'The dashboard loads less code when you open your project list.'
        : 'The dashboard loads less code when you open your project list, and CLI commands start faster.',
    }],
  },
  {
    version: '7.165.0',
    highlights: ({ canWrite, whatsNewOnly }) => canWrite && !whatsNewOnly ? [{
      title: 'AI referrals from Amplitude',
      text: 'Connect an Amplitude project to see which AI services referred page views and when the source data was incomplete.',
      command: 'canonry web-analytics providers',
    }] : [],
  },
  {
    version: '7.164.0',
    highlights: ({ canWrite }) => canWrite ? [{
      title: 'Social referrals in access logs',
      text: 'Traffic imports now count browser requests from social platforms. Open the file details to see how many matched.',
    }] : [],
  },
  {
    version: '7.163.0',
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
    version: '7.162.0',
    highlights: ({ canWrite, whatsNewOnly }) => canWrite && !whatsNewOnly ? [{
      title: 'WordPress blog drafts',
      text: 'Review a post on staging and use its revision to edit the draft on sites with the Canonry post module.',
      command: 'canonry wordpress post <project> <id> --staging --format json',
    }] : [],
  },
  {
    version: '7.161.0',
    highlights: ({ canWrite, whatsNewOnly }) => canWrite && !whatsNewOnly ? [{
      title: 'Reply to Google reviews',
      text: 'Check an unanswered Business Profile review and send the approved reply from the CLI.',
      command: 'canonry gbp reviews reply <project> --request <file> --format json',
    }] : [],
  },
  {
    version: '7.160.0',
    highlights: ({ canWrite, whatsNewOnly }) => canWrite && !whatsNewOnly ? [{
      title: 'WordPress password input',
      text: 'Connect WordPress using a named environment variable or a pipe to keep your Application Password out of the command line.',
      command: 'canonry wordpress connect <project> --url <url> --user <user> --app-password-env WP_APP_PASSWORD',
    }] : [],
  },
  {
    version: '7.159.0',
    highlights: ({ canWrite }) => canWrite ? [{
      title: 'Upload access logs from your dashboard',
      text: 'Open Traffic, choose Connect a source, then Access-log files. Select several nginx or Apache Combined logs, including gzip files.',
      bullets: [
        'Follow each file’s confirmed results and retry a stopped or failed import.',
        'Add more files from an existing log source’s Import logs button.',
      ],
    }] : [],
  },
  {
    version: '7.158.0',
    // Importing needs write authority. A hosted dashboard's readers import
    // through their agent (MCP takes log text), so they get no CLI command.
    highlights: ({ whatsNewOnly, canWrite }) => canWrite ? [{
      title: 'Import AI traffic from server logs',
      text: 'If your site runs on your own server, import its nginx or Apache access log to see AI crawler visits, AI user fetches and AI referrals.',
      bullets: whatsNewOnly
        ? [
            'Importing the same lines again, or an overlapping rotated file, never counts a request twice.',
            'Ask your agent to import the log lines.',
          ]
        : [
            'Plain or gzip files. Importing a file again, or an overlapping rotated file, never counts a request twice.',
            'Ask your agent to import log lines, or run the command below.',
          ],
      ...(!whatsNewOnly ? { command: 'canonry traffic import <project> --file /var/log/nginx/access.log' } : {}),
    }] : [],
  },
  {
    version: '7.155.0',
    highlights: ({ whatsNewOnly }) => [{
      title: 'Per-page AI traffic and citations for one engine',
      text: 'Ask your agent which pages ChatGPT cites and how much ChatGPT traffic they get, or pick Gemini, Claude, Perplexity or another engine.',
      bullets: [
        'Traffic counts the crawlers, assistant fetches and visitors of the company behind the engine; cited answers count only that engine’s answers.',
        'A figure the engine has nothing for shows as not measured, never as zero.',
      ],
      ...(!whatsNewOnly ? { command: 'canonry traffic pages <project> --engine chatgpt' } : {}),
    }],
  },
  {
    version: '7.154.0',
    highlights: ({ whatsNewOnly }) => [{
      title: 'AI traffic beside citations, per page',
      text: 'Ask your agent which pages AI answers cite, and how often AI crawlers, assistants and visitors from AI answers reach each one.',
      bullets: [
        'One list of your pages with AI crawler visits, assistant fetches, AI referral arrivals and cited answers for the same dates.',
        'Cited answers are split into non-brand and branded queries; ad clicks, search engine crawlers and redirects are counted apart.',
      ],
      ...(!whatsNewOnly ? { command: 'canonry traffic pages <project> --since <YYYY-MM-DD>' } : {}),
    }],
  },
  {
    version: '7.152.0',
    highlights: ({ whatsNewOnly }) => [{
      title: 'Mention verdicts in exported answers',
      text: 'JSON and CSV exports now include wrong-subject verdicts and affected Properties, so exported mention counts can follow the same rules as your reports.',
      ...(!whatsNewOnly ? { command: 'canonry results export <project> --format json' } : {}),
    }],
  },
  {
    version: '7.151.0',
    highlights: ({ canWrite, whatsNewOnly }) => canWrite ? [{
      title: 'Count citations to your GitHub repository or npm package',
      text: 'In Project settings, add an owned URL prefix so new checks count links to that page and its subpages.',
      ...(!whatsNewOnly ? { command: 'canonry project update <project> --add-owned-url github.com/owner/repo' } : {}),
    }] : [],
  },
  {
    version: '7.150.0',
    highlights: ({ whatsNewOnly }) => [{
      title: 'Cited share of voice counts non-brand queries',
      text: 'Monthly comparisons now leave out queries that name you when they count cited share of voice, as mention share already did, so a share you quoted earlier may read lower.',
      ...(!whatsNewOnly ? { command: 'canonry visibility-compare <project> --from <YYYY-MM> --to <YYYY-MM>' } : {}),
    }],
  },
  {
    version: '7.149.0',
    highlights: () => [{
      title: 'Faster dashboard loading',
      text: 'The overview loads project summaries with less processing, and smaller downloads speed up your first visit. Your reports and metrics stay the same.',
    }],
  },
  {
    version: '7.148.0',
    highlights: ({ whatsNewOnly }) => [{
      title: 'Brand mentions by query and engine',
      text: 'Ask your agent how often saved answers name a company for queries that contain a word or phrase.',
      bullets: [
        'Read all your project summaries or a full analytics report in one agent call.',
        'With approval, your agent can compare WordPress pages on staging and live sites or update page metadata.',
        'Source rankings and competitor comparisons now use all saved history when you select a query class. Ask for the latest sweep to narrow the time range.',
      ],
      ...(!whatsNewOnly ? { command: 'canonry answer-mentions <project> --query-contains insurance --query-class non-brand' } : {}),
    }],
  },
  {
    version: '7.147.0',
    highlights: ({ canWrite, whatsNewOnly }) => canWrite ? [{
      title: 'Google AI and platform performance',
      text: 'Open Search engines → Google → AI performance to see how much of your search traffic comes from Google’s AI features.',
      bullets: [
        'Check your website or a verified YouTube, Instagram, TikTok or X profile.',
        'Chart clicks, impressions and CTR, see your top pages and compare properties.',
      ],
      ...(!whatsNewOnly ? { command: 'canonry google report <project> --start <YYYY-MM-DD> --end <YYYY-MM-DD> --dashboard --dimension page' } : {}),
    }] : [],
  },
  {
    version: '7.146.0',
    highlights: ({ whatsNewOnly }) => [{
      title: 'Source mix by category',
      text: 'Ask your agent what share of AI answers cite a forum, a video or a social post, for each engine.',
      bullets: [
        'An answer counts once per source category, so each share reads as answers that cite at least one.',
        'Limit the read to the newest sweeps, so older answers do not dilute it.',
      ],
      ...(!whatsNewOnly ? { command: 'canonry sources <project> --last-sweeps 4 --by-provider' } : {}),
    }],
  },
  {
    version: '7.145.0',
    highlights: ({ canWrite }) => [{
      title: 'Find projects in the sidebar',
      text: 'Search tracked projects by name or domain.',
      bullets: [
        'Scroll through projects without losing the main links, or collapse the list.',
        ...(canWrite ? ['Open a project and choose More, then Project settings.'] : []),
      ],
    }],
  },
  {
    version: '7.142.0',
    // Every reader sees results by topic; making topics and moving queries needs write authority.
    highlights: ({ whatsNewOnly, canWrite }) => [{
      title: 'Results by topic',
      text: 'A By topic table on AI Visibility shows how often each group of your queries gets you mentioned and cited.',
      bullets: [
        ...(canWrite ? ['Make topics and move queries between them on the Queries tab.'] : []),
        'Open a topic to see each engine. Earlier answers count under the topic each query is in today.',
      ],
      ...(!whatsNewOnly ? { command: 'canonry visibility-stats <project> --by topic' } : {}),
    }],
  },
  {
    version: '7.141.0',
    // Every reader can ask which social posts get cited; naming an owner needs write authority.
    highlights: ({ whatsNewOnly, canWrite }) => [{
      title: 'Cited social posts and who owns them',
      text: 'Ask your agent which Reddit threads, YouTube videos and other social posts AI answers cite, with the title, community or channel behind each one.',
      bullets: [
        'A video or thread counts once however it was linked, with the queries and engines that cite it.',
        ...(canWrite ? ['Mark a channel, community or profile as yours or a competitor\'s to see whose posts get cited.'] : []),
      ],
      ...(!whatsNewOnly ? { command: 'canonry citations social <project>' } : {}),
    }],
  },
  {
    version: '7.140.0',
    highlights: ({ whatsNewOnly, canWrite }) => [{
      title: 'Webflow SEO and page changes',
      text: 'Ask your agent to compare saved Webflow snapshots and show which pages changed.',
      bullets: [
        'Check titles, headings, links and image descriptions against the page visitors saw.',
        ...(canWrite ? ['With publishing access, preview a draft and publish one approved post while other edits stay staged.'] : []),
      ],
      ...(!whatsNewOnly ? { command: 'canonry webflow seo-context <project> --stored-only' } : {}),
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
