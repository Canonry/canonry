import { expect, it } from 'vitest'
import { availableReleaseNotes, filterReleaseNotes, type ReleaseAudience } from '../src/lib/release-notes.js'

const operator: ReleaseAudience = { showResourceLinks: true, whatsNewOnly: false, canWrite: true, showFeedback: true }

const versions = (build: string, reader: ReleaseAudience) => availableReleaseNotes(build, reader).map(note => note.version)

it('orders stable releases newest first and omits prereleases, invalid builds and hidden links', () => {
  expect(versions('7.122.0-rc.1', operator)).toEqual(['7.117.0'])
  expect(versions('7.122.3+custom-build', operator)).toEqual(['7.122.0', '7.117.0'])
  expect(versions('7.122.0', { ...operator, showResourceLinks: false })).toEqual(['7.122.0'])
  for (const build of ['7.116.9', '7.117.0-rc.1+custom-build', '7.118.0-rc.01', '7.117.0+', 'unknown']) {
    expect(availableReleaseNotes(build)).toEqual([])
  }
})

it('omits feedback when disabled or read-only while allowing hosted operators to use their agent', () => {
  expect(versions('7.122.0', { ...operator, canWrite: false })).toEqual(['7.117.0'])
  expect(versions('7.122.0', { ...operator, showFeedback: false })).toEqual(['7.117.0'])
  expect(versions('7.122.0', { ...operator, whatsNewOnly: true })).toEqual(['7.122.0', '7.117.0'])
})

it('keeps commands off hosted dashboards and restricts write-only notes to authorized readers', () => {
  const hosted = availableReleaseNotes('7.205.0', { ...operator, whatsNewOnly: true })
  const viewer = versions('7.205.0', { ...operator, canWrite: false })
  const local = availableReleaseNotes('7.205.0', operator)
  expect(hosted.flatMap(note => note.highlights).filter(item => item.command)).toEqual([])
  // Hosted readers have no CLI, so the prose cannot send them to one either.
  const prose = (notes: typeof hosted) => notes.flatMap(note => note.highlights).flatMap(item => [item.text, ...(item.bullets ?? [])])
  const namesCli = (text: string) => /\bCLI\b|\bterminal\b|\b(?:canonry|cnry) [a-z]+ /.test(text)
  expect(prose(hosted).filter(namesCli)).toEqual([])
  expect(prose(local).some(namesCli)).toBe(true)
  // Scan diagnostics and the Overview changes are on every dashboard, read-only ones included.
  expect(viewer).toEqual(expect.arrayContaining(['7.126.0', '7.123.0']))
  expect(local.find(note => note.version === '7.128.0')?.highlights[0]?.command).toBe('canonry serve')
  for (const version of ['7.128.0', '7.163.0', '7.167.0']) {
    expect(local.some(note => note.version === version), version).toBe(true)
    expect(hosted.some(note => note.version === version), version).toBe(false)
    expect(viewer).not.toContain(version)
  }
  const hostedViewer = availableReleaseNotes('7.205.0', { ...operator, whatsNewOnly: true, canWrite: false })
  for (const version of ['7.147.0', '7.151.0', '7.158.0']) {
    expect(hosted.some(note => note.version === version), version).toBe(true)
    expect(hostedViewer.some(note => note.version === version), version).toBe(false)
    expect(viewer).not.toContain(version)
  }
  // 7.205.0 names local prompts only where a local install can show them, and schedules only
  // where no deployment may time the job itself. A read-only account has no link to setup and
  // cannot open project settings, so it gets no note.
  const nextSteps = (notes: typeof hosted) => notes.find(note => note.version === '7.205.0')?.highlights ?? []
  expect(nextSteps(local).map(h => h.title)).toEqual([
    'Next steps after your first result',
    'A schedule for Agent Readiness audit scans',
    'What to do when an engine fails',
  ])
  expect(nextSteps(local)[0]?.bullets).toContain('Repeat a scan or check every week with one click')
  expect(nextSteps(hosted).map(h => h.title)).toEqual(['Next steps after your first result', 'What to do when an engine fails'])
  expect(nextSteps(hosted)[0]?.bullets).toEqual([
    'Set up your agent',
    'Find Server traffic, SEO data, Search Console, and Google Analytics in one list',
  ])
  expect(viewer).not.toContain('7.205.0')
  expect(hostedViewer.some(note => note.version === '7.205.0')).toBe(false)
  // A read-only account can compare snapshots but must not get the publishing instruction.
  const webflow = (notes: typeof hosted) => notes.find(note => note.version === '7.140.0')?.highlights[0]?.bullets
  expect(webflow(hosted)).toEqual([expect.stringMatching(/compare|check/i), expect.stringMatching(/publish/i)])
  expect(webflow(hostedViewer)).toEqual([webflow(hosted)![0]])
})

it('shows separate refresh schedules only to people who can edit them', () => {
  for (const whatsNewOnly of [true, false]) {
    const audience = { ...operator, whatsNewOnly }
    const titles = (reader: ReleaseAudience) => availableReleaseNotes('7.200.0', reader)[0]?.highlights.map(highlight => highlight.title)
    expect(titles(audience)).toEqual(['Separate refresh schedules', 'AI Visibility reports for large portfolios'])
    expect(titles({ ...audience, canWrite: false })).toEqual(['AI Visibility reports for large portfolios'])
  }
})

it('filters release notes by title, bullets, command, and version only when allowed', () => {
  const all = availableReleaseNotes('7.139.0', operator)
  expect(filterReleaseNotes(all, 'canonry search').map(item => item.version)).toEqual(['7.139.0'])
  expect(filterReleaseNotes(all, 'landing pages').map(item => item.version)).toEqual(['7.135.0'])
  expect(filterReleaseNotes(all, 'canonry serve').map(item => item.version)).toEqual(['7.128.0'])
  expect(filterReleaseNotes(all, '7.126').map(item => item.version)).toEqual(['7.126.0'])
  expect(filterReleaseNotes(all, '7.126', { includeVersion: false })).toEqual([])
})
