import * as contracts from '@canonry/canonry-contracts'
import { describe, expect, it, vi } from 'vitest'
import { buildCompetitorSuggestions } from '../src/competitor-suggestions.js'

const project = {
  domain: 'subject.example',
  label: 'Subject',
  domains: ['subject.example'],
}

function answer(id: string, runId: string, text: string, citedDomains: string[], createdAt = '2026-01-01T00:00:00.000Z') {
  return { id, runId, createdAt, answerText: text, citedDomains, citedUrls: null, recommendedCompetitors: [] }
}

describe('buildCompetitorSuggestions', () => {
  it.each(['energy', 'Energy', 'ENERGY'])('does not suggest unpaired domain-word matches such as %s', async name => {
    const result = await buildCompetitorSuggestions({
      project,
      minAnswers: 3,
      answers: [
        answer('energy-source', 'run-1', 'A source list only.', ['energy.gov']),
        ...Array.from({ length: 3 }, (_, index) => answer(
          `energy-${index}`,
          'run-1',
          `${name} is a broad category in this answer.`,
          [],
        )),
      ],
      classifications: new Map(),
      tracked: [],
      claimedCompetitorAdds: new Set(),
    })

    expect(result.candidates[0]).toMatchObject({
      domain: 'energy.gov',
      namingAnswers: 3,
      pairedAnswers: 0,
      status: 'excluded',
      reason: 'unpaired-name',
    })
  })

  it('keeps a wide stored suggestion scan bounded while preserving candidate output', async ({ onTestFinished }) => {
    const domains = Array.from({ length: 600 }, (_, index) => `stored-rival-${index}.example`)
    const answers = Array.from({ length: 96 }, (_, index) => answer(
      `wide-${index}`,
      `run-${index}`,
      'Stored answer prose contains no candidate business name.',
      domains,
    ))
    // A regression walks each answer once per candidate. Measure the work
    // directly, only on this wide scan, while retaining the real matcher.
    const builds = vi.spyOn(contracts, 'compileBrandAliases')
    const walks = vi.spyOn(contracts, 'aliasOccurrencesAsWritten')
    onTestFinished(() => { builds.mockRestore(); walks.mockRestore() })
    const result = await buildCompetitorSuggestions({
      project,
      minAnswers: 3,
      answers,
      classifications: new Map(),
      tracked: [],
      claimedCompetitorAdds: new Set(),
    })

    expect(result.candidates).toHaveLength(domains.length)
    expect(result.candidates.every(candidate => candidate.namingAnswers === 0)).toBe(true)
    expect(builds).toHaveBeenCalledTimes(1)
    expect(walks).toHaveBeenCalledTimes(answers.length)
  })

  it('uses stored subdomain classifications and includes naming-only sweeps in the evidence span', async () => {
    const result = await buildCompetitorSuggestions({
      project, minAnswers: 1, tracked: [], claimedCompetitorAdds: new Set(),
      classifications: new Map([['news.publisher.example', 'editorial-media']]),
      answers: [
        answer('early', 'early-run', 'Rival is recommended.', [], '2026-01-01T00:00:00.000Z'),
        answer('middle', 'middle-run', 'Rival and Publisher are recommended.', ['rival.example', 'news.publisher.example'], '2026-01-02T00:00:00.000Z'),
        answer('late', 'late-run', 'Rival is recommended.', [], '2026-01-03T00:00:00.000Z'),
      ],
    })
    expect(result.candidates.find(row => row.domain === 'publisher.example')).toMatchObject({
      surfaceClass: 'editorial-media', status: 'excluded', reason: 'non-competitor-surface',
    })
    expect(result.candidates.find(row => row.domain === 'rival.example')).toMatchObject({
      namingAnswers: 3, citingAnswers: 1, bothAnswers: 1, sweeps: 3,
      firstSeenAt: '2026-01-01T00:00:00.000Z', lastSeenAt: '2026-01-03T00:00:00.000Z',
    })
  })

  it('joins named answer text to same-answer sources and counts answers exactly', async () => {
    const result = await buildCompetitorSuggestions({
      project,
      minAnswers: 3,
      answers: [
        answer('a1', 'run-1', 'Northstar is a useful choice.', ['northstar.example']),
        answer('a2', 'run-1', 'Northstar is a useful choice.', ['northstar.example']),
        answer('a3', 'run-2', 'Northstar is a useful choice.', ['northstar.example']),
        answer('a4', 'run-2', 'A source list only.', ['northstar.example', 'unrelated.example']),
      ],
      classifications: new Map(),
      tracked: [],
      claimedCompetitorAdds: new Set(),
    })

    const northstar = result.candidates.find(candidate => candidate.domain === 'northstar.example')
    expect(northstar).toMatchObject({
      namingAnswers: 3,
      citingAnswers: 4,
      bothAnswers: 3,
      pairedAnswers: 3,
      status: 'suggested',
      tracked: false,
    })
    expect(northstar?.names).toEqual([{ name: 'Northstar', answerCount: 3, pairedAnswers: 3 }])
    expect(result.candidates.find(candidate => candidate.domain === 'unrelated.example')).toMatchObject({
      status: 'excluded',
      reason: 'not-named',
    })
    expect(result.unresolvedNames).toEqual([])
  })

  it('keeps owned repositories in the source total without recommending their host as a competitor', async () => {
    const repo = 'https://github.com/Subject/tools'
    const result = await buildCompetitorSuggestions({
      project: { ...project, ownedUrlPrefixes: ['github.com/Subject/tools'] },
      minAnswers: 1, classifications: new Map(), tracked: [], claimedCompetitorAdds: new Set(),
      answers: [
        { ...answer('a1', 'run-1', `GitHub hosts [Subject](${repo}).`, ['github.com']), citedUrls: [repo] },
        { ...answer('a2', 'run-1', `Compare [Subject](${repo}/tree/main) with the fork.`, ['github.com']), citedUrls: [repo, repo + '-fork'] },
        { ...answer('a3', 'run-1', `GitHub hosts [Blue Harbor](${repo}-fork).`, ['github.com']), citedUrls: [repo + '-fork'] },
      ],
    })
    expect(result.sourceResults).toBe(3)
    expect(result.candidates).toMatchObject([{
      domain: 'github.com', namingAnswers: 2, citingAnswers: 2, pairedAnswers: 1,
      names: [{ name: 'GitHub', answerCount: 2, pairedAnswers: 1 }, { name: 'Blue Harbor', answerCount: 1, pairedAnswers: 1 }],
    }])
    expect(result.unresolvedNames).toEqual([])
  })

  it('does not treat a citation alone as a competitor and reports unresolved names', async () => {
    const result = await buildCompetitorSuggestions({
      project,
      minAnswers: 1,
      answers: [
        { ...answer('a1', 'run-1', 'A business called North Star is recommended.', ['unrelated.example']), recommendedCompetitors: ['North Star'] },
      ],
      classifications: new Map(),
      tracked: [],
      claimedCompetitorAdds: new Set(),
    })

    expect(result.candidates).toHaveLength(1)
    expect(result.candidates[0]).toMatchObject({ domain: 'unrelated.example', status: 'excluded', reason: 'not-named' })
    expect(result.unresolvedNames).toEqual([{ name: 'North Star', answerCount: 1 }])
  })

  it('keeps an anchored alias on the cited domain for operator review', async () => {
    const result = await buildCompetitorSuggestions({
      project,
      minAnswers: 1,
      answers: [answer('a1', 'run-1', 'A provider recommends [Blue Harbor](https://rival.example/home).', ['rival.example'])],
      classifications: new Map(),
      tracked: [],
      claimedCompetitorAdds: new Set(),
    })
    expect(result.candidates[0]).toMatchObject({
      domain: 'rival.example', namingAnswers: 0, pairedAnswers: 1,
      namedByOtherNameAnswers: 1,
      names: [{ name: 'Blue Harbor', answerCount: 1, pairedAnswers: 1 }],
    })
    expect(result.unresolvedNames).toEqual([])
  })

  it('keeps independently recommended businesses even when priced or sharing a prefix', async () => {
    const result = await buildCompetitorSuggestions({
      project, minAnswers: 1, mentionRanking: { ownNames: [project.label], limit: 10 },
      classifications: new Map(), claimedCompetitorAdds: new Set(), tracked: [],
      answers: [
        answer('a1', 'run-1', '1. **Park Dental**: $199 for new patients.\n2. **Ross Dentistry**: $189 for new patients.', []),
        answer('a2', 'run-1', 'I recommend **AAA** for roadside assistance.', []),
        answer('a3', 'run-2', 'I recommend **AAA Dental** for emergency care.', []),
      ],
    })
    expect(result.mostMentioned.map(row => row.name).sort()).toEqual(['AAA', 'AAA Dental', 'Park Dental', 'Ross Dentistry'])
    expect(result.competitorMentions).toBe(4)
  })

  it('never credits a name that would begin on a footnote mark', async () => {
    const result = await buildCompetitorSuggestions({
      project, minAnswers: 1, mentionRanking: { ownNames: [project.label], limit: 10 },
      classifications: new Map(), claimedCompetitorAdds: new Set(), tracked: [],
      answers: [
        answer('a1', 'run-1', 'I recommend **1Password** for families.', []),
        // The footnote's `1` and "password" are not 1Password.
        answer('a2', 'run-1', 'Keeper¹ password managers sync on every device.', []),
        answer('a3', 'run-2', 'Teams that share vaults pick 1Password.', []),
      ],
    })
    expect(result.mostMentioned.map(row => [row.name, row.answerCount])).toEqual([['1Password', 2]])
  })

  it('counts products under their independently named brand once per answer', async () => {
    const result = await buildCompetitorSuggestions({
      project, minAnswers: 1, mentionRanking: { ownNames: [project.label], limit: 10 },
      classifications: new Map(), claimedCompetitorAdds: new Set(), tracked: [],
      answers: [
        answer('a1', 'run-1', '1. **GAF Present** helps roofing teams present estimates in the home. ([gaf.com](https://www.gaf.com/en-us/contractors))', ['gaf.com']),
        answer('a2', 'run-1', '* **GAF Present:** If you install GAF materials, you can include product information in the proposal.', []),
        answer('a3', 'run-2', 'I recommend **GAF** for contractors who need measurements. **GAF QuickMeasure** provides roof reports.', []),
      ],
    })
    expect(result.mostMentioned.map(row => [row.name, row.answerCount])).toEqual([['GAF', 3]])
    expect(result.competitorMentions).toBe(3)
  })

  it('keeps anchored names on their own domains and leaves unrelated names unresolved', async () => {
    const result = await buildCompetitorSuggestions({
      project,
      minAnswers: 1,
      mentionRanking: { ownNames: [project.label], limit: 10 },
      answers: [answer(
        'a1',
        'run-1',
        'Try [Blue Harbor](https://blue.example/) or [Red Peak](https://red.example/).',
        ['blue.example', 'red.example'],
      )],
      classifications: new Map(),
      tracked: [],
      claimedCompetitorAdds: new Set(),
    })
    expect(result.candidates.find(candidate => candidate.domain === 'blue.example')?.names).toEqual(expect.arrayContaining([
      { name: 'Blue Harbor', answerCount: 1, pairedAnswers: 1 },
    ]))
    expect(result.candidates.find(candidate => candidate.domain === 'blue.example')?.names).not.toEqual(expect.arrayContaining([
      { name: 'Red Peak', answerCount: 1, pairedAnswers: 1 },
    ]))
    expect(result.candidates.find(candidate => candidate.domain === 'red.example')?.names).toEqual(expect.arrayContaining([
      { name: 'Red Peak', answerCount: 1, pairedAnswers: 1 },
    ]))
    expect(result.candidates.find(candidate => candidate.domain === 'red.example')?.names).not.toEqual(expect.arrayContaining([
      { name: 'Blue Harbor', answerCount: 1, pairedAnswers: 1 },
    ]))
    expect(result.unresolvedNames).toEqual([])
    expect(result.mostMentioned).toEqual([
      { name: 'Blue Harbor', answerCount: 1, domain: 'blue.example', citingAnswers: 1 },
      { name: 'Red Peak', answerCount: 1, domain: 'red.example', citingAnswers: 1 },
    ])

    const directory = await buildCompetitorSuggestions({
      project: { domain: 'harbordental.example', label: 'Harbor Dental' },
      minAnswers: 1, mentionRanking: { ownNames: ['Harbor Dental'], limit: 10 },
      classifications: new Map(), claimedCompetitorAdds: new Set(), tracked: [],
      answers: [
        answer('a1', 'run-1', [
          'Try [Smile Works](https://yelp.com/biz/smile) and [Bright Dental](https://yelp.com/biz/bright) for weekend appointments.',
          'Check the listings on **Yelp** and call to confirm insurance coverage before booking.',
          '- **Open Now**: Availability depends on the location.',
          '- **Cost**: Ask the office for a written estimate.',
          '- **Cons**: Weekend slots fill up quickly.',
          '**Sources**:',
          '- [Riverside Dentistry](https://riversidedentistry.example/insurance)',
        ].join('\n'), ['yelp.com', 'riversidedentistry.example']),
        answer('a2', 'run-2', [
          'I recommend Smile Works for Saturday appointments. Harbor Dental is open on weekdays.',
          '- **Oak Street Dental:** Call ahead for emergency visits.',
          '  - **Insurance Accepted:** PPO dental plans only.',
          '  - **Office Hours:** Weekdays only.',
          '  - **Phone Number:** 212-555-1234.',
          '  - **Price Range:** $35 to $90.',
          '  - **Wait Times:** Shorter in the morning.',
          '  - **Online Booking:** Open to existing patients.',
          '  - **Wheelchair Accessible:** Entrance on Oak Street.',
          '  - **Specialties:** Dental implants and restorative dentistry.',
          'Sources: [Riverside Dentistry](https://riversidedentistry.example/emergencies)',
        ].join('\n'), ['riversidedentistry.example']),
        answer('a3', 'run-3', [
          'If you need a second opinion first, these online services offer video consultations.',
          '- **Harbor** offers a free initial assessment.',
          '- **Bright**',
          '- **Dental Arts**',
          '### Sources and References',
          '- [Riverside Dentistry](https://riversidedentistry.example/video)',
        ].join('\n'), ['riversidedentistry.example']),
        answer('a4', 'run-3', [
          'Ask the dentist for a detailed estimate before agreeing to any treatment.',
          '[{"sources":[{"title":"Smile Works","url":"https://smileworks.example/fees"}]}]',
          '{',
          '  "sources": [',
          '    {',
          '      "title": "Bright Dental",',
          '      "url": "https://brightdental.example/fees"',
          '    }',
          '  ]',
          '}',
          '**Source:**',
          '- [Riverside Dentistry](https://riversidedentistry.example/fees)',
        ].join('\n'), ['riversidedentistry.example']),
      ],
    })
    expect(directory.mostMentioned).toEqual([
      { name: 'Smile Works', answerCount: 2, domain: null, citingAnswers: null },
      { name: 'Bright', answerCount: 1, domain: null, citingAnswers: null },
      { name: 'Bright Dental', answerCount: 1, domain: null, citingAnswers: null },
      { name: 'Dental Arts', answerCount: 1, domain: null, citingAnswers: null },
      { name: 'Harbor', answerCount: 1, domain: null, citingAnswers: null },
      { name: 'Oak Street Dental', answerCount: 1, domain: null, citingAnswers: null },
    ])

    const withUnresolved = await buildCompetitorSuggestions({
      project,
      minAnswers: 1,
      answers: [{ ...answer('a2', 'run-1', 'Try [Blue Harbor](https://blue.example/).', ['blue.example']), recommendedCompetitors: ['Loose Name'] }],
      classifications: new Map(),
      tracked: [],
      claimedCompetitorAdds: new Set(),
    })
    expect(withUnresolved.unresolvedNames).toEqual([{ name: 'Loose Name', answerCount: 1 }])
  })

  it('uses the canonical domain-label floor and normalizes tracked subdomains', async () => {
    const shortLabel = await buildCompetitorSuggestions({
      project,
      minAnswers: 1,
      answers: [answer('a1', 'run-1', 'QVX is a useful choice.', ['qvx.example'])],
      classifications: new Map(),
      tracked: [],
      claimedCompetitorAdds: new Set(),
    })
    expect(shortLabel.candidates[0]).toMatchObject({ domain: 'qvx.example', namingAnswers: 0, reason: 'not-named' })

    const tracked = await buildCompetitorSuggestions({
      project,
      minAnswers: 1,
      answers: [answer('a2', 'run-1', 'Rival is a useful choice.', ['offers.rival.example'])],
      classifications: new Map(),
      tracked: [{ domain: 'www.rival.example', aliases: ['Rival'] }],
      claimedCompetitorAdds: new Set(),
    })
    expect(tracked.candidates[0]).toMatchObject({ domain: 'rival.example', tracked: true, namingAnswers: 1 })
  })

  it('keeps bare-add matching for untracked domains inside a frozen scope', async () => {
    const result = await buildCompetitorSuggestions({
      project,
      minAnswers: 1,
      answers: [{
        ...answer('a1', 'run-1', 'Regionalonly is a useful choice.', ['regionalonly.example']),
        competitors: [],
      }],
      classifications: new Map(),
      tracked: [],
      claimedCompetitorAdds: new Set(),
    })

    expect(result.candidates[0]).toMatchObject({
      domain: 'regionalonly.example', namingAnswers: 1, status: 'suggested', tracked: false,
      names: [{ name: 'Regionalonly', answerCount: 1 }],
    })
  })

  it('records shared hosts when sources use multiple subdomains', async () => {
    const result = await buildCompetitorSuggestions({
      project,
      minAnswers: 1,
      answers: [
        answer('a1', 'run-1', 'Rival is useful.', ['offers.rival.example']),
        answer('a2', 'run-1', 'Rival is useful.', ['booking.rival.example']),
      ],
      classifications: new Map(),
      tracked: [],
      claimedCompetitorAdds: new Set(),
    })
    expect(result.candidates.find(candidate => candidate.domain === 'rival.example')).toMatchObject({ reason: 'shared-host' })
  })

  it('counts repeated anchored names per answer and excludes a canonical label from other-name counts', async () => {
    const result = await buildCompetitorSuggestions({
      project,
      minAnswers: 1,
      answers: [
        answer('a1', 'run-1', 'Try [Blue Harbor](https://rival.example/).', ['rival.example']),
        answer('a2', 'run-2', 'Try [Blue Harbor](https://rival.example/).', ['rival.example']),
        answer('a3', 'run-3', 'Try [Rival](https://rival.example/).', ['rival.example']),
      ],
      classifications: new Map(),
      tracked: [],
      claimedCompetitorAdds: new Set(),
    })
    expect(result.candidates[0]).toMatchObject({ namedByOtherNameAnswers: 2 })
    expect(result.candidates[0]?.names).toEqual(expect.arrayContaining([
      { name: 'Blue Harbor', answerCount: 2, pairedAnswers: 2 },
      { name: 'Rival', answerCount: 1, pairedAnswers: 1 },
    ]))
  })

  it('treats apex and www as one host form', async () => {
    const result = await buildCompetitorSuggestions({
      project,
      minAnswers: 1,
      answers: [answer('a1', 'run-1', 'Rival is useful.', ['www.rival.example', 'rival.example'])],
      classifications: new Map(),
      tracked: [],
      claimedCompetitorAdds: new Set(),
    })
    expect(result.candidates[0]).toMatchObject({ domain: 'rival.example', reason: null })
  })

  it('honors tracked, claimed, own-site, and marketplace exclusions', async () => {
    const result = await buildCompetitorSuggestions({
      project,
      minAnswers: 1,
      answers: [
        answer('a1', 'run-1', 'Tracked and Claimed are named.', ['tracked.example', 'claimed.example', 'subject.example', 'apartments.com']),
      ],
      classifications: new Map(),
      tracked: [{ domain: 'www.tracked.example', aliases: [] }],
      claimedCompetitorAdds: new Set(['claimed.example']),
    })

    expect(result.candidates.find(candidate => candidate.domain === 'tracked.example')).toMatchObject({ status: 'tracked', tracked: true })
    expect(result.candidates.find(candidate => candidate.domain === 'claimed.example')).toMatchObject({ status: 'excluded', reason: 'claimed-by-alias' })
    expect(result.candidates.some(candidate => candidate.domain === 'subject.example')).toBe(false)
    expect(result.candidates.some(candidate => candidate.domain === 'apartments.com')).toBe(false)
  })
})
