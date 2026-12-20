import { expect, it } from 'vitest'
import { availableReleaseNotes, filterReleaseNotes, type ReleaseAudience } from '../src/lib/release-notes.js'

const operator: ReleaseAudience = { showResourceLinks: true, whatsNewOnly: false, canWrite: true, showFeedback: true }

it('shows separate refresh schedules only to people who can edit them', () => {
  for (const whatsNewOnly of [true, false]) {
    const audience = { ...operator, whatsNewOnly }
    const titles = (reader: ReleaseAudience) => availableReleaseNotes('7.200.0', reader)[0]?.highlights.map(highlight => highlight.title)
    expect(titles(audience)).toEqual(['Separate refresh schedules', 'AI Visibility reports for large portfolios'])
    expect(titles({ ...audience, canWrite: false })).toEqual(['AI Visibility reports for large portfolios'])
  }
})

it('shows the AI Visibility performance update to hosted and self-hosted viewers from its stable release', () => {
  for (const whatsNewOnly of [true, false]) {
    const viewer = { whatsNewOnly, canWrite: false, showResourceLinks: false, showFeedback: false }
    const latest = (build: string) => filterReleaseNotes(availableReleaseNotes(build, viewer), 'AI Visibility')[0]?.version
    expect(latest('7.200.0-rc.1')).not.toBe('7.200.0')
    expect(latest('7.200.0')).toBe('7.200.0')
  }
})

it('shows dashboard startup improvements to viewers and CLI changes only on self-hosted dashboards', () => {
  const version = '7.166.0'
  for (const canWrite of [true, false]) {
    const hosted = availableReleaseNotes(version, { ...operator, canWrite, whatsNewOnly: true })[0]
    expect(hosted?.version).toBe(version)
    expect(hosted?.highlights[0]?.text).toContain('project list')
    expect(hosted?.highlights[0]?.text).not.toContain('CLI')
    expect(availableReleaseNotes(version, { ...operator, canWrite })[0]?.highlights[0]?.text).toContain('CLI')
  }
})

const discord = {
  version: '7.117.0',
  highlights: [expect.objectContaining({
    action: { label: 'Join our Discord', href: 'https://discord.gg/8K9yY7GywJ', icon: 'Discord' },
  })],
}
const feedback = {
  version: '7.122.0',
  highlights: [{
    title: 'Send feedback from your agent',
    text: 'Ask your AI agent to send feedback to the Canonry team, or run this in a terminal. It replaces the Feedback button, and API keys are removed before anything is sent.',
    command: 'canonry feedback "what happened"',
  }],
}

const overview = {
  version: '7.123.0',
  highlights: [{
    title: 'Overview shows gains too',
    text: 'What changed now counts the queries that gained a mention or citation beside the ones that lost one, and names the projects that held steady. Activity lists only jobs that failed, were stopped or are still running.',
  }],
}

it('features the Discord welcome invitation from its stable release through later builds', () => {
  for (const build of ['7.117.0', '7.117.0+custom-build', '7.117.1+custom-build', '7.121.1']) {
    expect(availableReleaseNotes(build)).toEqual([discord])
  }
})

it('adds the feedback note from 7.122.0, newest first, and carries it through later builds', () => {
  for (const build of ['7.122.0', '7.122.3+custom-build']) {
    expect(availableReleaseNotes(build, operator)).toEqual([feedback, discord])
  }
  for (const build of ['7.123.0', '7.125.5']) {
    expect(availableReleaseNotes(build, operator)).toEqual([overview, feedback, discord])
  }
  // A prerelease of 7.122.0 has not shipped the note yet.
  expect(availableReleaseNotes('7.122.0-rc.1', operator)).toEqual([discord])
})

const hostedFeedback = {
  version: '7.122.0',
  highlights: [{
    title: 'Send feedback from your agent',
    text: 'Ask your AI agent to send feedback to the Canonry team. It replaces the Feedback button, and API keys are removed before anything is sent.',
  }],
}

it('shows each note only to readers who can act on it', () => {
  const setup = { version: '7.128.0', highlights: [expect.objectContaining({ command: 'canonry serve' })] }
  expect(availableReleaseNotes('7.128.0', operator)[0]).toEqual(setup)
  for (const reader of [{ ...operator, whatsNewOnly: true }, { ...operator, canWrite: false }]) {
    expect(availableReleaseNotes('7.128.0', reader)).not.toContainEqual(setup)
  }
  // Hosted customers have no CLI, so their note names only the agent.
  expect(availableReleaseNotes('7.122.0', { ...operator, whatsNewOnly: true })).toEqual([hostedFeedback, discord])
  // Sending feedback needs write authority.
  expect(availableReleaseNotes('7.122.0', { ...operator, canWrite: false })).toEqual([discord])
  // An operator who hid feedback (`dashboard.showFeedback: false`) gets no pointer to it.
  expect(availableReleaseNotes('7.122.0', { ...operator, showFeedback: false })).toEqual([discord])
  expect(availableReleaseNotes('7.122.0', { ...operator, showResourceLinks: false })).toEqual([feedback])
  expect(availableReleaseNotes('7.122.0', { showResourceLinks: false, whatsNewOnly: true, canWrite: false, showFeedback: true })).toEqual([])
})

it.each(['7.163.0', '7.167.0'])('limits the CLI write release %s to self-hosted operators who can write', version => {
  expect(availableReleaseNotes(version, operator)[0]?.version).toBe(version)
  for (const reader of [{ ...operator, whatsNewOnly: true }, { ...operator, canWrite: false }]) {
    expect(availableReleaseNotes(version, reader).map(item => item.version)).not.toContain(version)
  }
})

it('shows the Overview note to every reader, hosted and read-only included', () => {
  expect(availableReleaseNotes('7.123.0', { showResourceLinks: false, whatsNewOnly: true, canWrite: false, showFeedback: false })).toEqual([overview])
})

it('shows the scan diagnostics note to hosted read-only viewers starting with its stable release', () => {
  const viewer = { showResourceLinks: false, whatsNewOnly: true, canWrite: false, showFeedback: false }
  expect(availableReleaseNotes('7.126.0-rc.1', viewer)).toEqual([overview])
  expect(availableReleaseNotes('7.126.0', viewer)).toEqual([
    { version: '7.126.0', highlights: [expect.objectContaining({ title: 'See why an Agent Readiness audit scan stopped' })] },
    overview,
  ])
  expect(availableReleaseNotes('7.135.0-rc.1', viewer)).toEqual([
    { version: '7.126.0', highlights: [expect.objectContaining({ title: 'See why an Agent Readiness audit scan stopped' })] },
    overview,
  ])
  const activityAndSeo = {
    version: '7.135.0',
    highlights: [
      expect.objectContaining({ title: 'Activity: sticky date bar and Landing pages', bullets: expect.arrayContaining([expect.stringContaining('Landing pages')]) }),
      expect.objectContaining({ title: 'SEO: clearer rank progress and query views', bullets: expect.arrayContaining([expect.stringContaining('AI Visibility')]) }),
    ],
  }
  const scanDiagnostics = { version: '7.126.0', highlights: [expect.objectContaining({ title: 'See why an Agent Readiness audit scan stopped' })] }
  for (const build of ['7.135.0', '7.139.0-rc.1']) {
    expect(availableReleaseNotes(build, viewer)).toEqual([activityAndSeo, scanDiagnostics, overview])
  }
  for (const build of ['7.139.0', '7.140.0-rc.1']) {
    expect(availableReleaseNotes(build, viewer)).toEqual([
      {
        version: '7.139.0',
        highlights: [{
          title: 'Faster full-text search across project evidence',
          text: 'Search stored answers, insights, research, social mentions, and reviews by relevance through your connected AI agent.',
          bullets: [
            expect.stringContaining('multi-word queries'),
            expect.stringContaining('per-Property citation status'),
          ],
        }],
      },
      activityAndSeo,
      scanDiagnostics,
      overview,
    ])
  }
  // Self-hosted operators get the CLI command and Aero recall bullet; hosted writers get Aero recall without CLI.
  expect(availableReleaseNotes('7.139.0', operator)[0]).toEqual({
    version: '7.139.0',
    highlights: [{
      title: 'Faster full-text search across project evidence',
      text: 'Search stored answers, insights, research, social mentions, and reviews by relevance from your AI agent or terminal.',
      bullets: [
        expect.stringContaining('multi-word queries'),
        expect.stringContaining('per-Property citation status'),
        expect.stringContaining('Aero can search saved notes and past conversations'),
      ],
      command: 'canonry search <project> "<query>" --kinds all',
    }],
  })
  expect(availableReleaseNotes('7.139.0', { ...operator, whatsNewOnly: true })[0]).toEqual({
    version: '7.139.0',
    highlights: [{
      title: 'Faster full-text search across project evidence',
      text: 'Search stored answers, insights, research, social mentions, and reviews by relevance through your connected AI agent.',
      bullets: [
        expect.stringContaining('multi-word queries'),
        expect.stringContaining('per-Property citation status'),
        expect.stringContaining('Aero can search saved notes and past conversations'),
      ],
    }],
  })
})

it('filters release notes by title, bullets, command, and version only when allowed', () => {
  const all = availableReleaseNotes('7.139.0', operator)
  expect(filterReleaseNotes(all, 'canonry search').map(item => item.version)).toEqual(['7.139.0'])
  expect(filterReleaseNotes(all, 'landing pages').map(item => item.version)).toEqual(['7.135.0'])
  expect(filterReleaseNotes(all, 'canonry serve').map(item => item.version)).toEqual(['7.128.0'])
  expect(filterReleaseNotes(all, '7.126').map(item => item.version)).toEqual(['7.126.0'])
  expect(filterReleaseNotes(all, '7.126', { includeVersion: false })).toEqual([])
})

it('excludes future, malformed or inapplicable release highlights', () => {
  for (const build of ['7.116.9', '7.117.0-rc.1+custom-build', '7.118.0-rc.01', '7.117.0+', 'unknown']) {
    expect(availableReleaseNotes(build)).toEqual([])
  }
  expect(availableReleaseNotes('7.118.0', { ...operator, showResourceLinks: false })).toEqual([])
})

it('shows both dashboard updates to hosted readers and keeps the mentions command on self-hosted dashboards', () => {
  const reader = { ...operator, canWrite: false }
  const hostedReader = { ...reader, whatsNewOnly: true }
  const hosted = availableReleaseNotes('7.149.0', hostedReader).slice(0, 2)
  expect(hosted.map(note => note.version)).toEqual(['7.149.0', '7.148.0'])
  for (const note of hosted) expect(note.highlights[0]?.command).toBeUndefined()
  expect(availableReleaseNotes('8.0.0-rc.1', hostedReader)).toContainEqual(hosted[0])
  expect(availableReleaseNotes('7.148.0', reader)[0]?.highlights[0]?.command).toContain('canonry answer-mentions')
})

it('offers access-log imports to readers who can write, with the CLI command only on self-hosted dashboards', () => {
  const [note] = availableReleaseNotes('7.158.0', operator)
  expect(note?.version).toBe('7.158.0')
  expect(note?.highlights).toEqual([expect.objectContaining({
    title: 'Import AI traffic from server logs',
    bullets: [
      'Plain or gzip files. Importing a file again, or an overlapping rotated file, never counts a request twice.',
      'Ask your agent to import log lines, or run the command below.',
    ],
    command: 'canonry traffic import <project> --file /var/log/nginx/access.log',
  })])
  // A hosted dashboard's readers import through their agent: same note, no command.
  const [hosted] = availableReleaseNotes('7.158.0', { ...operator, whatsNewOnly: true })
  expect(hosted?.version).toBe('7.158.0')
  expect(hosted?.highlights).toEqual([{
    title: 'Import AI traffic from server logs',
    text: 'If your site runs on your own server, import its nginx or Apache access log to see AI crawler visits, AI user fetches and AI referrals.',
    bullets: [
      'Importing the same lines again, or an overlapping rotated file, never counts a request twice.',
      'Ask your agent to import the log lines.',
    ],
  }])
  expect(availableReleaseNotes('7.158.0', { ...operator, canWrite: false }).some(release => release.version === '7.158.0')).toBe(false)
  expect(availableReleaseNotes('7.148.0', operator).some(release => release.version === '7.158.0')).toBe(false)
})

it('offers live Google reports to administrators and keeps the CLI example on self-hosted dashboards', () => {
  const build = '7.147.0'
  expect(availableReleaseNotes(build, { ...operator, canWrite: false }).some(note => note.version === build)).toBe(false)
  const hosted = availableReleaseNotes(build, { ...operator, whatsNewOnly: true })[0]
  expect(hosted?.version).toBe(build)
  expect(hosted?.highlights[0]?.command).toBeUndefined()
  expect(availableReleaseNotes(build, operator)[0]?.highlights[0]?.command).toContain('canonry google report')
})

it('tells every reader that cited share of voice counts non-brand queries, with the command only on a self-hosted dashboard', () => {
  const hosted = { ...operator, whatsNewOnly: true }
  for (const build of ['7.150.0', '8.0.0-rc.1']) {
    const reader = availableReleaseNotes(build, { ...hosted, canWrite: false }).find(note => note.version === '7.150.0')
    expect(reader?.version).toBe('7.150.0')
    expect(reader?.highlights).toEqual([{
      title: 'Cited share of voice counts non-brand queries',
      text: 'Monthly comparisons now leave out queries that name you when they count cited share of voice, as mention share already did, so a share you quoted earlier may read lower.',
    }])
  }
  expect(availableReleaseNotes('7.150.0-rc.1', operator).some(note => note.version === '7.150.0')).toBe(false)
  expect(availableReleaseNotes('7.150.0', operator)[0]?.highlights[0]?.command)
    .toBe('canonry visibility-compare <project> --from <YYYY-MM> --to <YYYY-MM>')
})

it('tells every reader about the source mix and shows the command only on a self-hosted dashboard', () => {
  const hosted = { ...operator, whatsNewOnly: true }
  for (const build of ['7.146.0', '7.147.9']) {
    const reader = availableReleaseNotes(build, { ...hosted, canWrite: false })[0]
    expect(reader?.version).toBe('7.146.0')
    expect(reader?.highlights).toHaveLength(1)
    expect(reader?.highlights[0]).toMatchObject({
      title: 'Source mix by category',
      text: 'Ask your agent what share of AI answers cite a forum, a video or a social post, for each engine.',
    })
    expect(reader?.highlights[0]?.command).toBeUndefined()
  }
  expect(availableReleaseNotes('7.146.0', operator)[0]?.highlights[0]?.command)
    .toBe('canonry sources <project> --last-sweeps 4 --by-provider')
})

it('tells every reader about per-page AI traffic and citations and shows the command only on a self-hosted dashboard', () => {
  const hosted = { ...operator, whatsNewOnly: true }
  for (const build of ['7.154.0', '7.155.0-rc.1']) {
    const reader = availableReleaseNotes(build, { ...hosted, canWrite: false })[0]
    expect(reader?.version).toBe('7.154.0')
    expect(reader?.highlights).toHaveLength(1)
    expect(reader?.highlights[0]?.title).toBe('AI traffic beside citations, per page')
    expect(reader?.highlights[0]?.command).toBeUndefined()
  }
  expect(availableReleaseNotes('7.154.0', operator)[0]?.highlights[0]?.command).toBe('canonry traffic pages <project> --since <YYYY-MM-DD>')
})

it('tells every reader about per-page traffic and citations for one engine and shows the command only on a self-hosted dashboard', () => {
  const hosted = { ...operator, whatsNewOnly: true }
  for (const build of ['7.155.0', '7.155.1']) {
    const reader = availableReleaseNotes(build, { ...hosted, canWrite: false })[0]
    expect(reader?.version).toBe('7.155.0')
    expect(reader?.highlights).toHaveLength(1)
    expect(reader?.highlights[0]?.title).toBe('Per-page AI traffic and citations for one engine')
    expect(reader?.highlights[0]?.command).toBeUndefined()
  }
  expect(availableReleaseNotes('7.155.0', operator)[0]?.highlights[0]?.command).toBe('canonry traffic pages <project> --engine chatgpt')
})

it('shows saved Webflow evidence to readers and limits publishing and CLI guidance to the right audiences', () => {
  const hosted = { ...operator, whatsNewOnly: true }
  for (const build of ['7.140.0', '7.141.0-rc.1']) {
    const reader = availableReleaseNotes(build, { ...hosted, canWrite: false })[0]
    expect(reader?.version).toBe('7.140.0')
    expect(reader?.highlights[0]?.text).toContain('saved Webflow')
    expect(JSON.stringify(reader)).not.toMatch(/publish|canonry webflow/i)
  }
  const writer = availableReleaseNotes('7.140.0', hosted)[0]?.highlights[0]
  expect(writer?.bullets).toContainEqual(expect.stringContaining('one approved post'))
  expect(writer?.command).toBeUndefined()
  expect(availableReleaseNotes('7.140.0', operator)[0]?.highlights[0]?.command)
    .toBe('canonry webflow seo-context <project> --stored-only')
})

it('shows cited social posts to every reader and keeps owner marking and the CLI command for the right audiences', () => {
  const hosted = { ...operator, whatsNewOnly: true }
  for (const build of ['7.141.0', '7.142.0-rc.1']) {
    const reader = availableReleaseNotes(build, { ...hosted, canWrite: false })[0]
    expect(reader?.version).toBe('7.141.0')
    expect(reader?.highlights[0]?.text).toContain('social posts AI answers cite')
    expect(JSON.stringify(reader)).not.toMatch(/Mark a channel|canonry citations/i)
  }
  const writer = availableReleaseNotes('7.141.0', hosted)[0]?.highlights[0]
  expect(writer?.bullets).toContainEqual(expect.stringContaining('yours or a competitor'))
  expect(writer?.command).toBeUndefined()
  expect(availableReleaseNotes('7.141.0', operator)[0]?.highlights[0]?.command).toBe('canonry citations social <project>')
})

it('shows results by topic to every reader and keeps topic editing and the CLI command for the right audiences', () => {
  const hosted = { ...operator, whatsNewOnly: true }
  for (const build of ['7.142.0', '7.145.0-rc.1']) {
    const reader = availableReleaseNotes(build, { ...hosted, canWrite: false })[0]
    expect(reader?.version).toBe('7.142.0')
    expect(reader?.highlights[0]?.text).toContain('By topic table on AI Visibility')
    expect(JSON.stringify(reader)).not.toMatch(/Make topics|canonry visibility-stats/i)
  }
  const writer = availableReleaseNotes('7.142.0', hosted)[0]?.highlights[0]
  expect(writer?.bullets).toContainEqual(expect.stringContaining('move queries between them on the Queries tab'))
  expect(writer?.command).toBeUndefined()
  expect(availableReleaseNotes('7.142.0', operator)[0]?.highlights[0]?.command).toBe('canonry visibility-stats <project> --by topic')
})

it('announces project search to every reader and the settings move to writers', () => {
  const viewer = availableReleaseNotes('7.145.0', { ...operator, whatsNewOnly: true, canWrite: false })[0]
  expect(viewer?.highlights[0]?.text).toContain('by name or domain')
  expect(JSON.stringify(viewer)).not.toContain('Project settings')
  const writer = availableReleaseNotes('7.145.0', operator)[0]
  expect(writer?.highlights[0]?.bullets).toContainEqual(expect.stringContaining('More, then Project settings'))
})

it('limits the owned URL settings note to writers and hides the CLI example on hosted dashboards', () => {
  const build = '7.151.0'
  expect(availableReleaseNotes(build, { ...operator, canWrite: false }).some(note => note.version === build)).toBe(false)
  const hosted = availableReleaseNotes(build, { ...operator, whatsNewOnly: true })[0]
  expect(hosted?.version).toBe(build)
  expect(hosted?.highlights[0]?.command).toBeUndefined()
  expect(availableReleaseNotes(build, operator)[0]?.highlights[0]?.command).toContain('--add-owned-url')
})

it('keeps report navigation visible to everyone and query edits for writers', () => {
  const version = '8.0.0'
  const highlights = (canWrite: boolean) => availableReleaseNotes(version, { ...operator, canWrite })[0]?.highlights[0]?.bullets
  expect(highlights(false)).toContainEqual(expect.stringContaining('Activity → Social'))
  expect(highlights(false)).not.toContainEqual(expect.stringContaining('edit a query'))
  expect(highlights(true)).toContainEqual(expect.stringContaining('edit a query'))
})
