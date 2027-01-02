import { createHash } from 'node:crypto'
import { AI_ENGINE_DOMAINS, compareText, TrafficEventConfidences, TrafficEvidenceKinds, TrafficSourceTypes, type NormalizedTrafficRequest } from '@canonry/canonry-contracts'
import { harborProperties } from './portfolio.js'
import type { DemoSeedContext, DemoSeedProject } from './types.js'

export const HOUR_MS = 3_600_000

/** Pages the sample sites link to but no longer have. */
const MISSING_PAGES = ['/financing/spring-promo/', '/offers/expired-summer-package/']

type Pages = readonly string[]
/** Pages one visit opens, in order: a person's first visit, a later one, or an AI agent's. */
interface SiteVisits { first: readonly Pages[]; later: readonly Pages[]; agent: readonly Pages[] }

const SUMMIT_VISITS: SiteVisits = {
  first: [
    ['/guides/how-much-does-a-roof-replacement-cost/', '/services/roof-replacement/', '/financing/'],
    ['/services/roof-repair/leak-repair/', '/reviews/', '/get-a-quote/'],
    ['/guides/metal-vs-asphalt-shingles/', '/services/roof-replacement/metal-roofing/'],
    ['/services/roof-replacement/asphalt-shingles/'],
    ['/services/roof-repair/', '/service-areas/', '/contact/'],
    ['/services/gutters/seamless-gutters/', '/get-a-quote/'],
    ['/reviews/', '/about/warranty/'],
    ['/services/roof-inspection/real-estate-inspection/'],
  ],
  later: [
    ['/get-a-quote/', '/get-a-quote/roof-details/', '/get-a-quote/schedule/', '/get-a-quote/thank-you/'],
    ['/reviews/', '/get-a-quote/'],
    ['/', '/financing/', '/financing/faq/'],
    ['/about/warranty/', '/contact/'],
  ],
  agent: [
    ['/guides/how-much-does-a-roof-replacement-cost/'],
    ['/services/roof-repair/emergency-tarping/', '/service-areas/'],
    ['/services/roof-replacement/metal-roofing/', '/guides/metal-vs-asphalt-shingles/', '/financing/'],
    ['/reviews/', '/about/warranty/'],
    ['/financing/spring-promo/', '/financing/'],
    ['/services/roof-repair/storm-damage/'],
  ],
}

function harborVisits(home: string, destination: string): SiteVisits {
  return {
    first: [
      [home, `${home}rooms/family-suite/`, `${home}offers/family-getaway/`],
      [`${destination}guides/family-travel/`, home, `${home}amenities/pool/`],
      [`${home}rooms/ocean-suite/`, `${home}reviews/`],
      [`${home}amenities/pet-friendly-stays/`, `${home}rooms/`],
      [`${home}experiences/sunset-cruise/`],
      [`${home}offers/`, `${home}offers/weekend-escape/`],
    ],
    later: [
      [`${home}rooms/ocean-suite/`, `${home}offers/weekend-escape/`, `${home}booking-confirmation/`],
      [home, `${home}location/`, `${home}offers/`],
      [`${home}faq/`, `${home}contact/`],
    ],
    agent: [
      [home, `${home}rooms/`],
      [`${home}amenities/pool/`],
      [`${home}offers/expired-summer-package/`, `${home}offers/`],
      [`${destination}guides/weekend-itinerary/`, `${home}location/`],
      [`${home}dining/`, `${home}dining/breakfast/`],
    ],
  }
}

/** Where a visit came from, as its first request shows it. */
interface Arrival { referer: string | null; query?: string }

const from = (domain: string, query?: string): Arrival => ({ referer: `https://${domain}/`, query })
const repeat = <T>(count: number, value: T): T[] => Array.from({ length: count }, () => value)

/** One entry per share of the visits, so ChatGPT sends about half. */
const AI_ANSWERS: readonly Arrival[] = [
  ...repeat(6, from(AI_ENGINE_DOMAINS.chatgpt, `utm_source=${AI_ENGINE_DOMAINS.chatgpt}`)),
  ...repeat(2, from(`www.${AI_ENGINE_DOMAINS.perplexity}`)),
  from(AI_ENGINE_DOMAINS.gemini), from(AI_ENGINE_DOMAINS.claude), from(AI_ENGINE_DOMAINS.copilotMicrosoft),
]
/** The other ways people come back. */
const LATER_ARRIVALS: readonly Arrival[] = [
  ...repeat(3, { referer: null }), ...repeat(3, from('www.google.com')), from('www.google.com', 'gclid=demo'),
  from('l.instagram.com'), { referer: null, query: 'utm_source=newsletter&utm_medium=email' },
]

const BROWSERS = [
  ...repeat(3, 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.0 Mobile/15E148 Safari/604.1'),
  ...repeat(2, 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/155.0.0.0 Safari/537.36'),
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/155.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.0 Safari/605.1.15',
  'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/155.0.0.0 Mobile Safari/537.36',
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/155.0.0.0 Safari/537.36 Edg/155.0.0.0',
]

/** Each agent's published user agent, with addresses from the list its operator publishes. */
const AGENTS = [
  ...repeat(3, { userAgent: 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; ChatGPT-User/1.0; +https://openai.com/bot', addresses: ['104.210.139.193', '104.210.139.226', '104.210.140.20'] }),
  { userAgent: 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Claude-User/1.0; +Claude-User@anthropic.com)', addresses: ['216.73.216.40', '216.73.217.12'] },
  { userAgent: 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Perplexity-User/1.0; +https://perplexity.ai/perplexity-user)', addresses: ['18.97.43.80', '18.97.43.82'] },
]
/** A documentation address, so in no operator's list. */
const UNLISTED_ADDRESS = '203.0.113.24'

/** Hours of the UTC day people arrive in, each up to two hours later: morning to evening in the US. */
const ARRIVAL_HOURS = [1, 12, 15, 18, 21]
/** Of ten people, two come back once and one comes back twice. */
const LATER_VISITS = [...repeat(7, 0), 1, 1, 2]
/** Hours between one visit and the next. */
const RETURN_AFTER_HOURS = [5, 22, 26, 49, 71, 98, 145, 193]
const AGENT_VISIT_EVERY_HOURS = 3

/** A made-up number below `size`, always the same for the same key. */
function draw(key: string, size: number): number {
  return createHash('sha256').update(key).digest().readUInt32BE() % size
}
const pick = <T>(key: string, values: readonly T[]): T => values[draw(key, values.length)]!

/**
 * The sample websites' made-up request log for the hours `[fromHour, toHour)`
 * since the epoch: AI agents reading pages for someone, and people who arrived
 * from an AI answer, some of whom came back. Each request belongs to one hour
 * and depends on nothing else, so the log reads the same in one range or many.
 */
export function demoRequests(context: Pick<DemoSeedContext, 'portfolio'>, project: DemoSeedProject, fromHour: number, toHour: number): NormalizedTrafficRequest[] {
  const site = `https://${project.domain}`
  const properties = project.id === context.portfolio.id ? harborProperties() : []
  // A visitor looks at one Property, on every visit.
  const visitsOf = (key: string): SiteVisits => {
    if (properties.length === 0) return SUMMIT_VISITS
    const property = pick(`${key} property`, properties)
    return harborVisits(`${property.path}/`, `/destinations/${property.market.key}/`)
  }
  const requests: NormalizedTrafficRequest[] = []
  const addVisit = (visit: { key: string; hour: number; pages: Pages; arrival: Arrival; userAgent: string; remoteIp: string; secondsPerPage: number }) => {
    if (visit.hour < fromHour || visit.hour >= toHour) return
    // It starts in the hour's first 45 minutes, so it ends within the hour.
    let at = visit.hour * HOUR_MS + draw(`${visit.key} start`, 45 * 60) * 1000
    for (const [index, path] of visit.pages.entries()) {
      const queryString = index === 0 ? visit.arrival.query ?? null : null
      requests.push({
        sourceType: TrafficSourceTypes.cloudflare, evidenceKind: TrafficEvidenceKinds['raw-request'], confidence: TrafficEventConfidences.observed,
        eventId: `${visit.key} ${index}`, observedAt: new Date(at).toISOString(), method: 'GET',
        requestUrl: `${site}${path}${queryString ? `?${queryString}` : ''}`, host: project.domain, path, queryString,
        status: MISSING_PAGES.some(page => path.endsWith(page)) ? 404 : 200,
        userAgent: visit.userAgent, remoteIp: visit.remoteIp,
        referer: index === 0 ? visit.arrival.referer : `${site}${visit.pages[index - 1]}`,
        latencyMs: null, requestSizeBytes: null, responseSizeBytes: null,
        providerResource: { type: 'cloudflare_zone', labels: {} }, providerLabels: {},
      })
      at += (visit.secondsPerPage + draw(`${visit.key} page ${index}`, visit.secondsPerPage * 2)) * 1000
    }
  }

  for (let turn = Math.floor(fromHour / AGENT_VISIT_EVERY_HOURS); turn * AGENT_VISIT_EVERY_HOURS < toHour; turn++) {
    const key = `${project.name} agent ${turn}`
    const agent = pick(`${key} name`, AGENTS)
    addVisit({
      key, hour: turn * AGENT_VISIT_EVERY_HOURS + draw(`${key} hour`, AGENT_VISIT_EVERY_HOURS),
      pages: pick(`${key} pages`, visitsOf(key).agent), arrival: { referer: null }, userAgent: agent.userAgent,
      remoteIp: draw(`${key} listed`, 8) === 0 ? UNLISTED_ADDRESS : pick(`${key} address`, agent.addresses), secondsPerPage: 1,
    })
  }

  // Start early enough to meet everyone whose later visit falls in the range.
  const longestJourneyHours = Math.max(...LATER_VISITS) * Math.max(...RETURN_AFTER_HOURS)
  for (let day = Math.floor((fromHour - longestJourneyHours) / 24) - 1; day * 24 < toHour; day++) {
    for (const [slot, startHour] of ARRIVAL_HOURS.entries()) {
      const visitor = day * ARRIVAL_HOURS.length + slot
      const key = `${project.name} visitor ${visitor}`
      // Some days are quieter than others.
      if (draw(`${key} stays away`, 8) === 0) continue
      const visits = visitsOf(key)
      const answer = pick(`${key} answer`, AI_ANSWERS)
      const person = { userAgent: pick(`${key} browser`, BROWSERS), remoteIp: `2001:db8::${(visitor >>> 16).toString(16)}:${(visitor & 0xffff).toString(16)}`, secondsPerPage: 40 }
      let hour = day * 24 + startHour + draw(`${key} hour`, 3)
      addVisit({ ...person, key: `${key} visit 0`, hour, pages: pick(`${key} pages`, visits.first), arrival: answer })
      for (let visit = 1; visit <= pick(`${key} later visits`, LATER_VISITS); visit++) {
        const visitKey = `${key} visit ${visit}`
        hour += pick(`${visitKey} after`, RETURN_AFTER_HOURS)
        addVisit({ ...person, key: visitKey, hour, pages: pick(`${visitKey} pages`, visits.later), arrival: pick(`${visitKey} arrival`, [...LATER_ARRIVALS, answer, answer]) })
      }
    }
  }
  return requests.sort((a, b) => compareText(a.observedAt, b.observedAt))
}
