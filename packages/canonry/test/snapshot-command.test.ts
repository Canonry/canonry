import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import { promisify } from 'node:util'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import Fastify from 'fastify'
import { createTestDatabase } from '../../db/test/fixture.js'
import { apiRoutes } from '@canonry/canonry-api-routes'
import type { SnapshotReportDto, SnapshotRequestDto } from '@canonry/canonry-contracts'
import { writeSnapshotPdf } from '../src/snapshot-pdf.js'
import { invokeCli, parseJsonOutput } from './cli-test-utils.js'
import { readPrintedPdf } from './helpers/printed-pdf.js'

const SNAPSHOT_FIXTURE: SnapshotReportDto = {
  companyName: 'Acme Corp',
  domain: 'acme.example.com',
  homepageUrl: 'https://acme.example.com',
  generatedAt: '2026-03-29T12:00:00.000Z',
  queries: ['best enterprise widget provider', 'who offers enterprise widget support'],
  competitors: ['widgetco.com', 'superwidgets.com'],
  profile: {
    industry: 'Manufacturing',
    summary: 'Acme Corp sells enterprise widget manufacturing and support services.',
    services: ['Widget manufacturing', 'Widget support'],
    categoryTerms: ['enterprise widgets', 'widget support'],
  },
  audit: {
    url: 'https://acme.example.com',
    finalUrl: 'https://acme.example.com',
    auditedAt: '2026-03-29T12:00:00.000Z',
    overallScore: 58,
    summary: 'Overall score 58/100 with weak schema completeness.',
    factors: [
      {
        id: 'schema-completeness',
        name: 'Schema Completeness',
        weight: 8,
        score: 2,
        findings: [{ type: 'missing', message: 'No Organization schema detected.' }],
        recommendations: ['Add Organization and Service schema.'],
      },
    ],
  },
  queryResults: [
    {
      query: 'best enterprise widget provider',
      providerResults: [
        {
          provider: 'openai',
          displayName: 'OpenAI',
          model: 'gpt-5.4',
          mentioned: false,
          cited: false,
          describedAccurately: 'not-mentioned',
          accuracyNotes: null,
          incorrectClaims: [],
          recommendedCompetitors: ['widgetco.com'],
          citedDomains: ['widgetco.com'],
          groundingSources: [],
          searchQueries: ['best enterprise widget provider'],
          answerText: 'WidgetCo is a strong option.',
          error: null,
        },
      ],
    },
    {
      query: 'who offers enterprise widget support',
      providerResults: [
        {
          provider: 'claude',
          displayName: 'Claude',
          model: 'claude-sonnet-4-6',
          mentioned: true,
          cited: true,
          describedAccurately: 'yes',
          accuracyNotes: 'Acme appears with an accurate service description.',
          incorrectClaims: [],
          recommendedCompetitors: ['superwidgets.com'],
          citedDomains: ['acme.example.com', 'superwidgets.com'],
          groundingSources: [],
          searchQueries: ['who offers enterprise widget support'],
          answerText: 'Acme Corp provides enterprise widget support.',
          error: null,
        },
      ],
    },
  ],
  summary: {
    totalQueries: 2,
    totalProviders: 1,
    totalComparisons: 2,
    mentionCount: 1,
    citationCount: 1,
    topCompetitors: [
      { name: 'widgetco.com', count: 1 },
      { name: 'superwidgets.com', count: 1 },
    ],
    visibilityGap: 'Acme Corp was mentioned in 1/2 provider responses and cited in 1/2.',
    whatThisMeans: ['Category visibility is inconsistent and competitors still win broad prompts.'],
    recommendedActions: ['Add Organization and Service schema.'],
  },
}

/** Right-to-left text as a reader who goes from left to right meets it. */
const fromTheLeft = (text: string) => [...text].reverse().join('')

const HELVETICA = ['Helvetica', 'Helvetica-Bold']
const DEJAVU = ['DejaVuSans', 'DejaVuSans-Bold']
const MENTIONED = 'was mentioned in 1/1 provider responses and cited in 1/1.'

describe('snapshot command', () => {
  let tmpDir: string
  let app: ReturnType<typeof Fastify>
  let originalConfigDir: string | undefined
  let originalTelemetryDisabled: string | undefined
  let originalCi: string | undefined
  const snapshotInputs: SnapshotRequestDto[] = []
  let db: ReturnType<typeof createTestDatabase>

  // The snapshot route delegates to this read-only fixture. Only the recorded
  // requests vary between cases, and the output modes use distinct filenames.
  beforeEach(() => { snapshotInputs.length = 0 })
  beforeAll(async () => {
    tmpDir = path.join(os.tmpdir(), `canonry-snapshot-${crypto.randomUUID()}`)
    fs.mkdirSync(tmpDir, { recursive: true })

    originalConfigDir = process.env.CANONRY_CONFIG_DIR
    originalTelemetryDisabled = process.env.CANONRY_TELEMETRY_DISABLED
    originalCi = process.env.CI
    process.env.CANONRY_CONFIG_DIR = tmpDir
    process.env.CANONRY_TELEMETRY_DISABLED = '1'
    process.env.CI = '1'

    const dbPath = path.join(tmpDir, 'test.db')
    db = createTestDatabase(dbPath)

    app = Fastify()
    app.register(apiRoutes, {
      db,
      skipAuth: true,
      onSnapshotRequested: async (input: SnapshotRequestDto) => {
        snapshotInputs.push(input)
        return { ...SNAPSHOT_FIXTURE, companyName: input.companyName }
      },
    })
    await app.listen({ host: '127.0.0.1', port: 0 })

    const address = app.server.address()
    const port = typeof address === 'object' && address ? address.port : 0
    fs.writeFileSync(
      path.join(tmpDir, 'config.yaml'),
      JSON.stringify({
        apiUrl: `http://127.0.0.1:${port}`,
        database: dbPath,
        apiKey: 'cnry_test',
        providers: {},
      }),
      'utf-8',
    )
  })

  afterAll(async () => {
    await app?.close()
    db?.$client.close()
    if (originalConfigDir === undefined) delete process.env.CANONRY_CONFIG_DIR
    else process.env.CANONRY_CONFIG_DIR = originalConfigDir
    if (originalTelemetryDisabled === undefined) delete process.env.CANONRY_TELEMETRY_DISABLED
    else process.env.CANONRY_TELEMETRY_DISABLED = originalTelemetryDisabled
    if (originalCi === undefined) delete process.env.CI
    else process.env.CI = originalCi
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it('accepts legacy --phrases and returns the snapshot report as JSON', async () => {
    const result = await invokeCli([
      'snapshot',
      'Acme Corp',
      '--domain',
      'acme.example.com',
      '--phrases',
      'best enterprise widget provider,who offers enterprise widget support',
      '--format',
      'json',
    ])

    expect(result.exitCode).toBe(undefined)
    expect(result.stderr).toBe('')
    const parsed = JSON.parse(result.stdout) as SnapshotReportDto
    expect(parsed.audit.overallScore).toBe(58)
    expect(parsed.summary.topCompetitors[0]?.name).toBe('widgetco.com')
    expect(snapshotInputs.at(-1)?.queries).toEqual([
      'best enterprise widget provider',
      'who offers enterprise widget support',
    ])
  })

  it('forwards provider selection through the generated client and API', async () => {
    const result = await invokeCli([
      'snapshot', 'Acme Corp', '--domain', 'acme.example.com',
      '--provider', 'gemini', '--provider', 'local', '--provider', 'gemini',
      '--provider-mode', 'api', '--format', 'json',
    ])
    expect(result.exitCode).toBeUndefined()
    expect(result.stderr).toBe('')
    expect(JSON.parse(result.stdout)).toMatchObject({ companyName: 'Acme Corp' })
    expect(snapshotInputs.at(-1)).toMatchObject({ providers: ['gemini', 'local'], providerMode: 'api' })
  })

  it.each([['--provider-mode', 'invalid'], ['--provider', '  ']])('rejects %s %s before calling the API', async (flag, value) => {
    const result = await invokeCli(['snapshot', 'Acme', '--domain', 'acme.example.com', flag, value, '--format', 'json'])
    expect(result.exitCode).toBe(1)
    expect(result.stderr).toContain(flag)
    expect(snapshotInputs).toEqual([])
  })

  it('creates a markdown report when --md is provided', async () => {
    const originalCwd = process.cwd()
    process.chdir(tmpDir)
    try {
      const result = await invokeCli([
        'snapshot',
        'Acme Corp',
        '--domain',
        'acme.example.com',
        '--md',
      ])

      expect(result.exitCode).toBe(undefined)
      expect(result.stdout).toContain('Markdown saved:')
      const files = fs.readdirSync(tmpDir).filter(f => f.endsWith('.md'))
      const mdFile = files.find(f => f.includes('acme-corp-snapshot'))!
      expect(mdFile).toBeDefined()
      const content = fs.readFileSync(path.join(tmpDir, mdFile), 'utf-8')
      expect(content).toContain('# AI Perception Snapshot: Acme Corp')

      // A file name keeps the letters of every script, but only as many as fit.
      const long = await invokeCli(['snapshot', 'विजेट 24 '.repeat(20), '--domain', 'acme.example.com', '--md', '--format', 'json'])
      expect(long.exitCode).toBeUndefined()
      const names = fs.readdirSync(tmpDir).filter(f => f.startsWith('विजेट'))
      expect(names).toEqual([expect.stringMatching(/^(विजेट-24-){5}विजेट-snapshot-[\d-]+\.md$/)])
      expect(long.stderr.trim()).toBe(`Saved markdown: ${path.resolve(names[0]!)}`)
    } finally {
      process.chdir(originalCwd)
    }
  })

  it('creates a markdown report at --output path', async () => {
    const mdPath = path.join(tmpDir, 'acme-report.md')
    const result = await invokeCli([
      'snapshot',
      'Acme Corp',
      '--domain',
      'acme.example.com',
      '--output',
      mdPath,
    ])

    expect(result.exitCode).toBe(undefined)
    expect(result.stdout).toContain(`Markdown saved: ${mdPath}`)
    const text = result.stdout
    expect(text).toContain('AEO audit: 58/100')
    expect(text).toContain('Top competitors AI recommended instead: widgetco.com (1), superwidgets.com (1)')
    expect(text).toContain('OpenAI')
    const md = fs.readFileSync(mdPath, 'utf-8')
    expect(md).toContain('# AI Perception Snapshot: Acme Corp')
    expect(md).toContain('**Agent Readiness score:** 58/100')
    expect(md).toContain('## Visibility Gap (Citations + Mentions)')
    expect(md).toContain('Acme Corp was mentioned in 1/2 provider responses')
    expect(md).toContain('## Competitors AI Recommends Instead')
    expect(md).toContain('| widgetco.com | 1 |')
    expect(md).toContain('## Provider Comparison')
    expect(md).toContain('### "best enterprise widget provider"')
    expect(md).toContain('| OpenAI | No | No |')
    expect(md).toContain('| Claude | Yes | Yes |')
    expect(md).toContain('## Audit Factors')
    expect(md).toContain('| Schema Completeness |')
    expect(md).toContain('Generated by [Canonry]')
  })

  it('creates a PDF report when --pdf is provided', async () => {
    const originalCwd = process.cwd()
    process.chdir(tmpDir)
    try {
      // The built-in PDF font has no Ł, so this also needs the font file the package ships.
      const args = ['snapshot', 'Łódź Dental', '--domain', 'acme.example.com', '--pdf', '--format', 'text']
      const packageRoot = process.env.CANONRY_SMOKE_PACKAGE_ROOT
      // The packaging job exercises the installed lazy chunk against the same local fixture.
      const result = packageRoot
        ? await promisify(execFile)(process.execPath, [path.join(packageRoot, 'bin/canonry.mjs'), ...args], {
            env: { HOME: tmpDir, CANONRY_CONFIG_DIR: tmpDir, CANONRY_TELEMETRY_DISABLED: '1', CANONRY_DISABLE_UPDATE_CHECK: '1' },
          })
        : await invokeCli(args)
      if ('exitCode' in result) expect(result.exitCode).toBeUndefined()
      const pdfFiles = fs.readdirSync(tmpDir).filter(f => f.endsWith('.pdf'))
      expect(pdfFiles).toHaveLength(1)
      expect(pdfFiles[0]).toMatch(/^łódź-dental-snapshot-/)
      const pdfPath = path.join(tmpDir, pdfFiles[0]!)
      const contents = fs.readFileSync(pdfPath)
      expect(contents.subarray(0, 5).toString('utf-8')).toBe('%PDF-')
      const printed = await readPrintedPdf(contents)
      expect(printed.title).toBe('Łódź Dental AI Perception Snapshot')
      expect(printed.lines).toContain('Łódź Dental')
      expect(result.stdout).toContain(`PDF saved: ${fs.realpathSync(pdfPath)}`)
    } finally {
      process.chdir(originalCwd)
    }
  })

  it('keeps the paid answers when a file or stdout cannot be written', async () => {
    const originalCwd = process.cwd()
    process.chdir(tmpDir)
    try {
      fs.mkdirSync('taken.pdf')
      const args = ['snapshot', 'Acme Corp', '--domain', 'acme.example.com']
      const kept = path.resolve('taken-20260329T120000000Z.json')
      const pdfFailed = { file: path.resolve('taken.pdf'), error: expect.stringContaining('EISDIR') }

      // The report is on stdout too, but a filter behind it may keep one field only, so it always gets a file of its own.
      // With `--md` and `--pdf`, `--output` names the Markdown file, and the PDF is saved under a name of its own.
      const json = await invokeCli([...args, '--md', '--pdf', '--output', 'taken.pdf', '--format', 'json'])
      expect(json.exitCode).toBe(1)
      expect(JSON.parse(json.stdout)).toEqual(SNAPSHOT_FIXTURE)
      expect(JSON.parse(fs.readFileSync(kept, 'utf-8'))).toEqual(SNAPSHOT_FIXTURE)
      // stderr is this one JSON object, so it also has to name the files that were saved.
      expect(JSON.parse(json.stderr)).toEqual({
        error: {
          code: 'SNAPSHOT_SAVE_FAILED',
          message: expect.stringMatching(/taken\.pdf: EISDIR.*The full report is in \S+\/taken-20260329T120000000Z\.json\. Running the command again would pay for new answers\.$/),
          details: { failed: [pdfFailed], saved: [expect.stringMatching(/acme-corp-snapshot-[\d-]+\.pdf$/), kept] },
        },
      })

      // An earlier report is never overwritten. This one is printed instead: as JSON it already was, and text is only a summary.
      fs.writeFileSync(kept, 'earlier answers')
      const again = await invokeCli([...args, '--pdf', '--output', 'taken.pdf', '--format', 'json'])
      expect(again.exitCode).toBe(1)
      expect(JSON.parse(again.stdout)).toEqual(SNAPSHOT_FIXTURE)
      expect(JSON.parse(again.stderr)).toMatchObject({
        error: {
          message: expect.stringContaining('The full report is printed above as JSON.'),
          details: { failed: [pdfFailed, { file: kept, error: expect.stringContaining('EEXIST') }], saved: [] },
        },
      })
      const text = await invokeCli([...args, '--pdf', '--output', 'taken.pdf', '--format', 'text'])
      expect(text.exitCode).toBe(1)
      expect(text.stdout).toContain('AEO audit: 58/100')
      expect(parseJsonOutput(text.stdout)).toEqual(SNAPSHOT_FIXTURE)
      expect(text.stderr).toContain('The full report is printed above as JSON.')
      expect(fs.readFileSync(kept, 'utf-8')).toBe('earlier answers')

      // A full disk behind stdout, or a reader that has gone. Node says so only to those who listen for it.
      const pdf = path.resolve('acme.pdf')
      let pdfCameFirst = false
      const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(((_text: string, done: () => void) => {
        pdfCameFirst ||= fs.existsSync(pdf)
        process.stdout.emit('error', new Error('ENOSPC: no space left on device, write'))
        done()
        return false
      }) as typeof process.stdout.write)
      try {
        const report = path.resolve('acme-20260329T120000000Z.json')
        const stdoutFailed = { file: 'stdout', error: 'ENOSPC: no space left on device, write' }
        const full = await invokeCli([...args, '--pdf', '--output', 'acme.pdf', '--format', 'json'])
        expect(full.exitCode).toBe(1)
        expect(JSON.parse(full.stderr)).toMatchObject({
          error: { message: expect.stringContaining(`The full report is in ${report}.`), details: { failed: [stdoutFailed], saved: [pdf, report] } },
        })
        expect(JSON.parse(fs.readFileSync(report, 'utf-8'))).toEqual(SNAPSHOT_FIXTURE)
        expect(pdfCameFirst).toBe(false)

        // That file exists now, so stderr is the only place left, for the line about the PDF too.
        const last = await invokeCli([...args, '--pdf', '--output', 'acme.pdf', '--format', 'text'])
        expect(last.stderr).toContain(`PDF saved: ${pdf}`)
        expect(parseJsonOutput(last.stderr)).toEqual(SNAPSHOT_FIXTURE)
        expect(last.stderr).toContain(`Could not write ${report}: EEXIST`)

        // The summary can still fit on the disk when the whole report no longer does.
        stdout.mockImplementationOnce(((_text: string, done: () => void) => { done(); return true }) as typeof process.stdout.write)
        const nearlyFull = await invokeCli([...args, '--pdf', '--output', 'taken.pdf', '--format', 'text'])
        expect(parseJsonOutput(nearlyFull.stderr)).toEqual(SNAPSHOT_FIXTURE)
      } finally {
        stdout.mockRestore()
      }

      // stdout sent to a file: Node leaves half a report there when the disk fills up, and says nothing at all.
      const { fstatSync, writeFileSync } = fs
      const redirected: string[] = []
      const stat = vi.spyOn(fs, 'fstatSync').mockImplementation(((file: number) => file === 1 ? { isFile: () => true } : fstatSync(file)) as typeof fs.fstatSync)
      const write = vi.spyOn(fs, 'writeFileSync').mockImplementation((file, text, options) => {
        if (file !== 1) return writeFileSync(file, text, options)
        if (redirected.push(String(text)) > 1) throw new Error('ENOSPC: no space left on device, write')
      })
      try {
        const whole = await invokeCli([...args, '--format', 'json'])
        expect(whole).toMatchObject({ exitCode: undefined, stdout: '' })
        expect(redirected).toEqual([`${JSON.stringify(SNAPSHOT_FIXTURE)}\n`])
        const half = await invokeCli([...args, '--output', 'half.md', '--format', 'json'])
        expect(half.exitCode).toBe(1)
        expect(JSON.parse(half.stderr)).toMatchObject({ error: { details: { failed: [{ file: 'stdout' }], saved: [path.resolve('half.md'), path.resolve('half-20260329T120000000Z.json')] } } })
      } finally {
        stat.mockRestore()
        write.mockRestore()
      }
    } finally {
      process.chdir(originalCwd)
    }
  })

  it.each([
    {
      companyName: 'Café Müller',
      query: 'best café near the old town',
      competitor: 'Bäckerei Groß',
      cover: ['Café Müller', 'acme.example.com'],
      printed: [`Café Müller ${MENTIONED}`, 'best café near the old town', 'Bäckerei Groß'],
      fonts: HELVETICA,
    },
    {
      companyName: 'Łódź Dental',
      // Wider than the page, so it has to continue on a second line.
      query: 'gdzie w Łodzi znaleźć dobrego dentystę, który przyjmuje dzieci i pracuje także w sobotę rano',
      competitor: 'Zdrowy Uśmiech Żoliborz',
      cover: ['Łódź Dental', 'acme.example.com'],
      printed: [
        `Łódź Dental ${MENTIONED}`,
        'gdzie w Łodzi znaleźć dobrego dentystę, który przyjmuje dzieci i pracuje także w sobotę rano',
        'Zdrowy Uśmiech Żoliborz',
      ],
      fonts: DEJAVU,
    },
    {
      companyName: 'Şişli Klinik',
      query: 'İstanbul’da en iyi diş kliniği hangisi?',
      // Berber comes first here, because fontkit picks a script from the first letter and its rules for this one crash.
      competitor: 'ⴰⵣⵓⵍ Ağız ve Diş Sağlığı',
      cover: ['Şişli Klinik', 'acme.example.com'],
      printed: [`Şişli Klinik ${MENTIONED}`, 'İstanbul’da en iyi diş kliniği hangisi?', 'ⴰⵣⵓⵍ Ağız ve Diş Sağlığı'],
      fonts: DEJAVU,
    },
    {
      companyName: 'شركة المثال',
      // Brackets turn around in a right-to-left line. So would this slash, but the typeface has no mirror image of it.
      query: 'أفضل بديل (HubSpot Marketing Hub) في دبي \u2215 الشارقة',
      // Persian: the invisible mark between the halves only stops the letters around it from joining.
      // Urdu: the typeface lacks two of its letters, and a joined word with a hole in it cannot be read.
      // Hebrew first: its rules join no letters, and must not be applied to the Arabic word after it.
      competitor: 'نمونه\u200Cسازان / بہترین کلینک ہے / פרי خوخ',
      cover: [fromTheLeft('شركة المثال'), 'acme.example.com'],
      printed: [
        // An English sentence keeps its order around an Arabic name, and an Arabic query around an English one.
        `${fromTheLeft('شركة المثال')} ${MENTIONED}`,
        `${fromTheLeft('في دبي \u2215 الشارقة')} (HubSpot Marketing Hub) ${fromTheLeft('أفضل بديل')}`,
        `recommended instead: ${fromTheLeft('نمونهسازان')} / [Urdu or Pashto text] / ${fromTheLeft('פרי خوخ')}`,
      ],
      joined: ['ل', 'ا', 'خ'],
      fonts: DEJAVU,
    },
    {
      // No typeface in the package has these letters. The domain stands in for the name.
      companyName: '東京ウィジェット',
      query: '東京で一番おすすめの ウィジェット会社、2026年版',
      competitor: 'ウィジェット商会 (Widget\u2011Shokai) ✅',
      cover: ['acme.example.com'],
      printed: [
        `acme.example.com ${MENTIONED}`,
        'Query 1: [Japanese text] 2026 [Chinese or Japanese text]',
        'recommended instead: [Japanese text] (Widget-Shokai) [symbol]',
      ],
      fonts: HELVETICA,
    },
  ])('prints a report about $companyName', async ({ companyName, query, competitor, cover, printed, joined = [], fonts }) => {
    // The long link has no space to break at, and must still stay on the page.
    const answer = { ...SNAPSHOT_FIXTURE.queryResults[0]!.providerResults[0]!, accuracyNotes: `See https://acme.example.com/${'reviews/'.repeat(20)}` }
    const file = await writeSnapshotPdf({
      ...SNAPSHOT_FIXTURE,
      companyName,
      queries: [query],
      queryResults: [{ query, providerResults: [{ ...answer, recommendedCompetitors: [competitor] }] }],
      summary: { ...SNAPSHOT_FIXTURE.summary, visibilityGap: `${companyName} ${MENTIONED}`, topCompetitors: [{ name: competitor, count: 1 }] },
    }, path.join(tmpDir, 'printed', `${companyName}.pdf`))
    const page = await readPrintedPdf(fs.readFileSync(file))

    expect(page.title).toBe(`${companyName} AI Perception Snapshot`)
    expect(page.lines.slice(1, page.lines.findIndex(line => line.startsWith('Generated:')))).toEqual(cover)
    for (const text of printed) expect(page.lines.join(' ')).toContain(text)
    for (const letter of joined) expect(page.shapesOf(letter)).toBeGreaterThan(1)
    expect(page.rightEdge).toBeLessThanOrEqual(612 - 48)
    expect(page.fonts).toEqual(fonts)
  })
})
