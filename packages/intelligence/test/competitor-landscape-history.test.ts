import { describe, expect, it } from 'vitest'
import {
  buildCompetitorLandscapeHistory,
  type CompetitorLandscapeHistorySnapshot,
} from '../src/competitor-landscape-history.js'
import { buildShareOfVoiceFrame } from '../src/share-of-voice-frame.js'

function snapshot(
  overrides: Partial<CompetitorLandscapeHistorySnapshot> = {},
): CompetitorLandscapeHistorySnapshot {
  return {
    id: 'snapshot-1',
    createdAt: '2026-09-01T00:00:00.000Z',
    answerText: null,
    projectMentioned: false,
    citedDomains: [],
    citedUrls: null,
    ...overrides,
  }
}

describe('buildShareOfVoiceFrame', () => {
  it('scores the project share at wire precision, not a tenth', () => {
    // 1 of 3 named credits is 33.333333%; a tenth rounding sent 33.3.
    const frame = buildShareOfVoiceFrame({
      tracked: true, classSelected: true, projectMentions: 1, answeredResults: 3,
      competitors: [{ domain: 'rival.example', mentions: 2 }],
    })
    expect([frame.availability, frame.denominator, frame.score]).toEqual(['measured', 3, 33.333333])
  })

  it('keeps a share a coarser rounding sent as 0, and scores nothing without mentions', () => {
    // 1 of 2,500 credits is 0.04%, which a tenth rounding sent as 0.
    const small = buildShareOfVoiceFrame({
      tracked: true, classSelected: true, projectMentions: 1, answeredResults: 2500,
      competitors: [{ domain: 'rival.example', mentions: 2499 }],
    })
    expect(small.score).toBe(0.04)
    const none = buildShareOfVoiceFrame({
      tracked: true, classSelected: true, projectMentions: 0, answeredResults: 3,
      competitors: [{ domain: 'rival.example', mentions: 0 }],
    })
    expect([none.reason, none.score]).toEqual(['no-mentions', null])
  })

  it('counts a slice against the whole read\'s observed set, never re-applying the floor', () => {
    // Harbor has 2 mentions in this slice, under the floor of 3; the whole read selected it.
    const input = {
      tracked: false, classSelected: true, projectMentions: 1, answeredResults: 4,
      competitors: [{ domain: 'harbor.example', mentions: 2 }, { domain: 'summit.example', mentions: 3 }],
    }
    const slice = buildShareOfVoiceFrame({
      ...input,
      observedFrame: { basis: 'observed', domains: ['harbor.example', 'summit.example', 'lakeside.example'] },
    })
    expect(slice).toMatchObject({
      basis: 'observed', availability: 'measured', reason: null, denominator: 6, competitorMentions: 5, score: 16.666667,
      domains: ['harbor.example', 'summit.example', 'lakeside.example'],
    })
    expect(slice.comparison).toEqual([
      { domain: 'harbor.example', mentions: 2 },
      { domain: 'summit.example', mentions: 3 },
      { domain: 'lakeside.example', mentions: 0 },
    ])
    // Selecting from the slice alone keeps 1 competitor and publishes nothing.
    const alone = buildShareOfVoiceFrame(input)
    expect([alone.reason, alone.domains, alone.competitorMentions]).toEqual(['insufficient-observed', ['summit.example'], 3])
  })

  it('keeps an inherited frame\'s own state, and pins ignore it', () => {
    const base = { tracked: false, classSelected: true, projectMentions: 1, answeredResults: 2 }
    const under = buildShareOfVoiceFrame({
      ...base, competitors: [{ domain: 'summit.example', mentions: 5 }],
      observedFrame: { basis: 'observed', domains: ['summit.example'] },
    })
    expect([under.basis, under.reason, under.score]).toEqual(['observed', 'insufficient-observed', null])
    const none = buildShareOfVoiceFrame({ ...base, competitors: [], observedFrame: { basis: null, domains: [] } })
    expect([none.basis, none.reason, none.comparison]).toEqual([null, 'no-competitors', []])
    const pinned = buildShareOfVoiceFrame({
      ...base, tracked: true, competitors: [{ domain: 'rival.example', mentions: 1 }],
      observedFrame: { basis: 'observed', domains: ['other.example'] },
    })
    expect([pinned.basis, pinned.domains, pinned.score]).toEqual(['tracked', ['rival.example'], 50])
  })
})

describe('buildCompetitorLandscapeHistory', () => {
  it('keeps each share of voice at wire precision, and the shares sum to about 100', () => {
    const result = buildCompetitorLandscapeHistory({
      project: { domain: 'acme.example', label: 'Acme', domains: ['acme.example'] },
      pinned: [{ domain: 'rival.example', label: 'Rival' }],
      shareOfVoiceEligible: true,
      classifications: new Map(),
      snapshots: [
        snapshot({ id: 'a', answerText: 'Acme is one option.', projectMentioned: true }),
        snapshot({ id: 'b', answerText: 'Rival is the pick.' }),
        snapshot({ id: 'c', answerText: 'Rival again.' }),
      ],
    })
    // 1 of 3 and 2 of 3 credits: 33.333333 and 66.666667, where a tenth rounding sent 33.3 and 66.7.
    expect(result.project).toMatchObject({ mentionCount: 1, shareOfVoice: 33.333333 })
    expect(result.pinned).toEqual([expect.objectContaining({ domain: 'rival.example', mentionCount: 2, shareOfVoice: 66.666667 })])
    expect(result.evidence.mentionCredits).toBe(3)
  })

  it('keeps owned-host boundaries before grouping sibling sources by registrable domain', () => {
    const result = buildCompetitorLandscapeHistory({
      project: { domain: 'acme.example', label: 'Acme', domains: ['acme.example', 'owned.platform.example'] },
      pinned: [{ domain: 'rival.platform.example', label: 'Rival' }],
      shareOfVoiceEligible: true,
      classifications: new Map(),
      snapshots: [snapshot({
        answerText: 'Rival is another option.',
        citedDomains: ['rival.platform.example'],
        citedUrls: ['https://rival.platform.example/product'],
      })],
    })

    expect(result.project).toMatchObject({ citationCount: 0, mentionCount: 0 })
    expect(result.pinned).toEqual([expect.objectContaining({
      domain: 'platform.example', citationCount: 1, mentionCount: 1, shareOfVoice: 100,
    })])
  })

  it('attributes only the project paths on shared hosts, including mixed answers', () => {
    const repo = 'https://github.com/Canonry/canonry'
    const fork = repo + '-fork'
    const result = buildCompetitorLandscapeHistory({
      project: { domain: 'canonry.ai', label: 'Canonry', domains: [], ownedUrlPrefixes: ['github.com/Canonry/canonry'] },
      pinned: [], shareOfVoiceEligible: true, classifications: new Map(),
      snapshots: [
        snapshot({ id: 'ours', citedDomains: ['github.com'], citedUrls: [repo] }),
        snapshot({ id: 'mixed', citedDomains: ['github.com'], citedUrls: [repo, fork] }),
        snapshot({ id: 'unknown', citedDomains: ['github.com'] }),
      ],
    })
    expect(result.project).toMatchObject({ citationCount: 2, mentionCount: 0, sampleUrls: [repo] })
    expect(result.otherSources).toMatchObject([{ domain: 'github.com', citationCount: 2, sampleUrls: [fork] }])
  })

  it('counts exact owned hosts and their descendants without claiming the parent or sibling hosts', () => {
    const result = buildCompetitorLandscapeHistory({
      project: { domain: 'shop.platform.example', label: 'Shop', domains: ['shop.platform.example'] },
      pinned: [],
      shareOfVoiceEligible: true,
      classifications: new Map(),
      snapshots: [
        snapshot({ id: 'owned', citedUrls: ['https://shop.platform.example/product', 'https://blog.shop.platform.example/post'] }),
        snapshot({ id: 'sibling', citedUrls: ['https://other.platform.example/review'] }),
        snapshot({ id: 'parent', citedUrls: ['https://platform.example/'] }),
      ],
    })

    expect(result.project).toMatchObject({ domain: 'shop.platform.example', citationCount: 1 })
    expect(result.project.sampleUrls).toEqual(['https://shop.platform.example/product', 'https://blog.shop.platform.example/post'])
    expect(result.otherSources).toEqual([expect.objectContaining({ domain: 'platform.example', citationCount: 2 })])
  })

  it('keeps answer-text mention share separate from source citations, while retaining source-only evidence', () => {
    const result = buildCompetitorLandscapeHistory({
      project: {
        domain: 'acme.example',
        label: 'Acme',
        domains: ['acme.example'],
      },
      pinned: [{ domain: 'pinned.example', label: 'Pinned' }],
      shareOfVoiceEligible: true,
      classifications: new Map([
        ['rival.example', 'direct-competitor'],
        ['news.example', 'editorial-media'],
      ]),
      snapshots: [
        snapshot({
          id: 'one',
          createdAt: '2026-08-01T00:00:00.000Z',
          answerText: 'Acme and Rival are both useful.',
          projectMentioned: true,
          citedDomains: ['rival.example', 'news.example'],
          citedUrls: ['https://rival.example/guide', 'https://news.example/review'],
        }),
        snapshot({
          id: 'two',
          createdAt: '2026-08-02T00:00:00.000Z',
          answerText: 'Pinned is another option.',
          projectMentioned: false,
          citedDomains: ['pinned.example'],
          citedUrls: ['https://pinned.example/'],
        }),
        // A historical source-only row must retain its citation but never be
        // invented into a negative or a mention denominator.
        snapshot({
          id: 'three',
          createdAt: '2026-08-03T00:00:00.000Z',
          answerText: null,
          projectMentioned: false,
          citedDomains: ['rival.example'],
          citedUrls: null,
        }),
      ],
    })

    expect(result.evidence).toMatchObject({
      answeredResults: 2,
      sourceResults: 3,
      missingAnswerTextResults: 1,
      mentionCredits: 2,
    })
    expect(result.project).toMatchObject({
      domain: 'acme.example',
      mentionCount: 1,
      shareOfVoice: 50,
      citationCount: 0,
    })
    expect(result.pinned).toEqual([
      expect.objectContaining({
        domain: 'pinned.example',
        pinned: true,
        mentionCount: 1,
        shareOfVoice: 50,
        citationCount: 1,
        sampleUrls: ['https://pinned.example/'],
      }),
    ])
    expect(result.observed).toEqual([
      expect.objectContaining({
        domain: 'rival.example',
        pinned: false,
        mentionCount: 1,
        shareOfVoice: null,
        citationCount: 2,
        sampleUrls: ['https://rival.example/guide'],
      }),
    ])
    expect(result.otherSources).toEqual([
      expect.objectContaining({
        domain: 'news.example',
        surfaceClass: 'editorial-media',
        mentionCount: 0,
        shareOfVoice: null,
        citationCount: 1,
      }),
    ])
  })

  it('credits a mention only for a brand named in prose, never for its citation chip', () => {
    // Shape of an OpenAI web-search answer: the pinned competitor and the
    // project appear only in the inline source chips.
    const chips = '([pinned.example](https://pinned.example/rates?utm_source=chatgpt.com), [Acme](https://acme.example/?utm_source=chatgpt.com))'
    const result = buildCompetitorLandscapeHistory({
      project: { domain: 'acme.example', label: 'Acme', domains: ['acme.example'] },
      pinned: [{ domain: 'pinned.example', label: 'Pinned' }],
      shareOfVoiceEligible: true,
      classifications: new Map(),
      snapshots: [
        snapshot({
          id: 'chips-only',
          answerText: `Bayside Flats has the lowest fees. ${chips}`,
          citedDomains: ['pinned.example', 'acme.example'],
          citedUrls: ['https://pinned.example/rates', 'https://acme.example/'],
        }),
        snapshot({
          id: 'prose',
          createdAt: '2026-09-02T00:00:00.000Z',
          answerText: `Pinned is cheaper. ${chips}`,
          citedDomains: ['pinned.example'],
          citedUrls: ['https://pinned.example/rates'],
        }),
      ],
    })
    expect(result.evidence).toMatchObject({ answeredResults: 2, mentionCredits: 1 })
    expect(result.pinned).toEqual([
      expect.objectContaining({ domain: 'pinned.example', mentionCount: 1, citationCount: 2 }),
    ])
  })

  it('discovers direct competitors from stored cited URLs, keeps zero-observation pins, and credits every named brand once per answer', () => {
    const result = buildCompetitorLandscapeHistory({
      project: {
        domain: 'acme.example',
        label: 'Acme',
        domains: ['acme.example'],
      },
      pinned: [
        { domain: 'pinned.example', label: 'Pinned' },
        { domain: 'zero.example', label: 'Zero' },
      ],
      shareOfVoiceEligible: true,
      classifications: new Map([['rival.example', 'direct-competitor']]),
      snapshots: [
        snapshot({
          answerText: 'Acme, Pinned, and Rival are worth comparing. Rival is mentioned twice: Rival.',
          projectMentioned: true,
          citedUrls: ['https://blog.rival.example/compare'],
        }),
      ],
    })

    expect(result.evidence.mentionCredits).toBe(2)
    expect(result.pinned.map(row => [row.domain, row.mentionCount, row.shareOfVoice])).toEqual([
      ['pinned.example', 1, 50],
      ['zero.example', 0, 0],
    ])
    expect(result.observed).toEqual([
      expect.objectContaining({
        domain: 'rival.example',
        mentionCount: 1,
        citationCount: 1,
        shareOfVoice: null,
      }),
    ])
  })

  it('matches an operator-supplied pinned label when it differs from the domain label', () => {
    const result = buildCompetitorLandscapeHistory({
      project: { domain: 'acme.example', label: 'Acme', domains: ['acme.example'] },
      pinned: [{ domain: 'rival-holdings.example', label: 'Rival Holdings' }],
      shareOfVoiceEligible: true,
      classifications: new Map(),
      snapshots: [snapshot({
        answerText: 'Rival Holdings is another option.',
        citedDomains: [],
        citedUrls: [],
      })],
    })

    expect(result.pinned[0]).toMatchObject({ mentionCount: 1, shareOfVoice: 100 })
  })

  it('counts a short generated label once when duplicate identities merge', () => {
    const generated = { domain: 'car.com', label: 'car', labelSource: 'domain' as const }
    const result = buildCompetitorLandscapeHistory({
      project: { domain: 'acme.example', label: 'Acme', domains: ['acme.example'] },
      pinned: [generated, { ...generated, domain: 'www.car.com' }],
      shareOfVoiceEligible: true,
      classifications: new Map(),
      snapshots: [
        snapshot({
          id: 'ordinary-word',
          answerText: 'Acme helps you rent a car.',
          projectMentioned: true,
          frozenCompetitors: [generated],
        }),
        snapshot({ id: 'written-domain', answerText: 'Compare car.com.', citedDomains: ['car.com'] }),
      ],
    })

    // A tracked competitor's 3-letter label counts as a word ("rent a car"),
    // once per answer even though car.com and www.car.com are both pinned.
    expect(result.pinned).toEqual([expect.objectContaining({
      domain: 'car.com', mentionCount: 2, citationCount: 1, shareOfVoice: 66.666667,
    })])
    expect(result.evidence.mentionCredits).toBe(3)
  })

  it('applies the safe domain label threshold to automatically observed competitors', () => {
    const result = buildCompetitorLandscapeHistory({
      project: { domain: 'acme.example', label: 'Acme', domains: ['acme.example'] },
      pinned: [],
      shareOfVoiceEligible: true,
      classifications: new Map([['car.com', 'direct-competitor']]),
      snapshots: [snapshot({
        answerText: 'Acme helps you rent a car.',
        projectMentioned: true,
        citedDomains: ['car.com'],
      })],
    })

    expect(result.observed).toEqual([expect.objectContaining({
      domain: 'car.com', mentionCount: 0, citationCount: 1, shareOfVoice: null,
    })])
    expect(result.project.shareOfVoice).toBeNull()
    expect(result.reason).toBe('insufficient-observed')
  })

  it('preserves explicitly curated short labels and aliases across merged identities', () => {
    const result = buildCompetitorLandscapeHistory({
      project: { domain: 'acme.example', label: 'Acme', domains: ['acme.example'] },
      pinned: [
        { domain: 'ibm.com', label: 'ibm', labelSource: 'domain' },
        { domain: 'www.ibm.com', label: 'IBM' },
        { domain: 'car.com', label: 'car', labelSource: 'domain' },
      ],
      shareOfVoiceEligible: true,
      classifications: new Map(),
      snapshots: [snapshot({
        answerText: 'IBM and CAR are both options.',
        frozenCompetitors: [{ domain: 'car.com', label: 'car', labelSource: 'domain', aliases: ['CAR'] }],
      })],
    })

    expect(result.pinned).toEqual([
      expect.objectContaining({ domain: 'ibm.com', mentionCount: 1, shareOfVoice: 50 }),
      expect.objectContaining({ domain: 'car.com', mentionCount: 1, shareOfVoice: 50 }),
    ])
  })

  it('includes classified and frozen direct competitors mentioned without citations, but hides zero-activity observed rows', () => {
    const result = buildCompetitorLandscapeHistory({
      project: { domain: 'acme.example', label: 'Acme', domains: ['acme.example'] },
      pinned: [],
      shareOfVoiceEligible: true,
      classifications: new Map([
        ['classified-only.example', 'direct-competitor'],
        ['zero-activity.example', 'direct-competitor'],
      ]),
      snapshots: [snapshot({
        answerText: 'Classified Only and Legacy Rival are alternatives.',
        citedDomains: [],
        citedUrls: [],
        frozenCompetitors: [{
          domain: 'legacy-rival.example',
          label: 'Legacy Rival',
          aliases: ['Legacy'],
        }],
      })],
    })

    expect(result.observed.map(row => row.domain)).toEqual([
      'classified-only.example',
      'legacy-rival.example',
    ])
    expect(result.observed).toEqual(expect.arrayContaining([
      expect.objectContaining({ domain: 'classified-only.example', mentionCount: 1, citationCount: 0 }),
      expect.objectContaining({ domain: 'legacy-rival.example', mentionCount: 1, citationCount: 0 }),
    ]))
    expect(result.observed.some(row => row.domain === 'zero-activity.example')).toBe(false)
  })

  it('withholds share of voice when the selection pools query classes, keeping the counts', () => {
    const options = {
      project: { domain: 'acme.example', label: 'Acme', domains: ['acme.example'] },
      pinned: [{ domain: 'rival.example', label: 'Rival' }],
      classifications: new Map(),
      snapshots: [
        snapshot({ id: 's1', answerText: 'Acme is the pick.', projectMentioned: true }),
        snapshot({ id: 's2', answerText: 'Rival is the pick.' }),
      ],
    } as const

    const scoped = buildCompetitorLandscapeHistory({ ...options, shareOfVoiceEligible: true })
    expect(scoped.project).toMatchObject({ mentionCount: 1, shareOfVoice: 50 })
    expect(scoped.pinned[0]).toMatchObject({ mentionCount: 1, shareOfVoice: 50 })

    const pooled = buildCompetitorLandscapeHistory({ ...options, shareOfVoiceEligible: false })
    expect(pooled.project).toMatchObject({ mentionCount: 1, shareOfVoice: null })
    expect(pooled.pinned[0]).toMatchObject({ mentionCount: 1, shareOfVoice: null })
    expect(pooled.evidence.mentionCredits).toBe(scoped.evidence.mentionCredits)
  })

  it('counts slices against the whole read\'s observed frame, so they sum to the whole', () => {
    // Harbor: 2 answers in each slice, 4 in the whole. Summit and Lakeside: 3 each, one slice each.
    const a = [
      snapshot({ id: 'a1', answerText: 'Harbor Health and Summit Care both fit.' }),
      snapshot({ id: 'a2', answerText: 'Summit Care fits.' }),
      snapshot({ id: 'a3', answerText: 'Harbor Health and Summit Care, or Acme.', projectMentioned: true }),
    ]
    const b = [
      snapshot({ id: 'b1', answerText: 'Harbor Health and Lakeside Medical both fit.' }),
      snapshot({ id: 'b2', answerText: 'Lakeside Medical fits.' }),
      snapshot({ id: 'b3', answerText: 'Harbor Health and Lakeside Medical.' }),
    ]
    const options = {
      project: { domain: 'acme.example', label: 'Acme', domains: ['acme.example'] },
      pinned: [],
      shareOfVoiceEligible: true,
      classifications: new Map([
        ['harbor-health.example', 'direct-competitor'],
        ['summit-care.example', 'direct-competitor'],
        ['lakeside-medical.example', 'direct-competitor'],
      ] as const),
    }
    const whole = buildCompetitorLandscapeHistory({ ...options, snapshots: [...a, ...b] })
    expect([whole.basis, whole.reason, whole.evidence.mentionCredits]).toEqual(['observed', null, 11])
    expect(whole.comparison).toEqual([
      { domain: 'harbor-health.example', mentions: 4 },
      { domain: 'summit-care.example', mentions: 3 },
      { domain: 'lakeside-medical.example', mentions: 3 },
    ])
    const frame = { basis: 'observed' as const, domains: whole.comparison.map(row => row.domain) }
    const [left, right] = [a, b].map(snapshots => buildCompetitorLandscapeHistory({ ...options, snapshots, observedFrame: frame }))
    expect(left!.comparison).toEqual([
      { domain: 'harbor-health.example', mentions: 2 },
      { domain: 'summit-care.example', mentions: 3 },
      { domain: 'lakeside-medical.example', mentions: 0 },
    ])
    expect(right!.comparison).toEqual([
      { domain: 'harbor-health.example', mentions: 2 },
      { domain: 'summit-care.example', mentions: 0 },
      { domain: 'lakeside-medical.example', mentions: 3 },
    ])
    expect([left!.reason, left!.project.shareOfVoice, right!.reason, right!.project.shareOfVoice]).toEqual([null, 16.666667, null, 0])
    expect(left!.evidence.mentionCredits + right!.evidence.mentionCredits).toBe(whole.evidence.mentionCredits)
    // Each slice alone would publish nothing: one competitor clears the floor in each.
    const leftAlone = buildCompetitorLandscapeHistory({ ...options, snapshots: a })
    expect([leftAlone.reason, leftAlone.comparison]).toEqual(['insufficient-observed', [{ domain: 'summit-care.example', mentions: 3 }]])
  })
})
