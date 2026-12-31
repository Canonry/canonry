import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import { promisify } from 'node:util'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import Fastify from 'fastify'
import { PDFDocument } from 'pdf-lib'
import { createTestDatabase } from '../../db/test/fixture.js'
import { apiRoutes } from '@canonry/canonry-api-routes'
import type { SnapshotReportDto, SnapshotRequestDto } from '@canonry/canonry-contracts'
import { drawSnapshotPdf } from '../src/snapshot-pdf.js'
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

/** What a server of another version could send: the answers, without fields that the command reads. */
const LACKING_FIELDS = { companyName: 'Half a Report', queryResults: SNAPSHOT_FIXTURE.queryResults }

/** Right-to-left text as a reader who goes from left to right meets it. */
const fromTheLeft = (text: string) => [...text].reverse().join('')

const HELVETICA = ['Helvetica', 'Helvetica-Bold']
const DEJAVU = ['DejaVuSans', 'DejaVuSans-Bold']
const MENTIONED = 'was mentioned in 1/1 provider responses and cited in 1/1.'
/** Too long for one line of a table. */
const TWO_LINES = 'Widget Repair and Overnight Maintenance Partners of the Old Town, the Harbour, the Lower Valley and the Islands'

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
        const { companyName } = input
        return companyName === LACKING_FIELDS.companyName ? LACKING_FIELDS as SnapshotReportDto : { ...SNAPSHOT_FIXTURE, companyName }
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

  it('saves every report under a name of its own', async () => {
    const originalCwd = process.cwd()
    process.chdir(fs.mkdtempSync(path.join(tmpDir, 'names-')))
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-28T12:00:00.000Z') })
    const run = (...flags: string[]) => invokeCli(['snapshot', 'Acme Corp', '--domain', 'acme.example.com', ...flags])
    const named = (rest: string) => `acme-corp-snapshot-2026-12-28${rest}`
    const files = () => fs.readdirSync('.').sort()
    try {
      // The first report of a day gets the usual name, which scripts may look for.
      const first = await run('--md')
      expect(first.exitCode).toBeUndefined()
      expect(first.stdout).toContain(`Markdown saved: ${path.resolve(named('.md'))}`)
      expect(fs.readFileSync(named('.md'), 'utf-8')).toContain('# AI Perception Snapshot: Acme Corp')
      fs.writeFileSync(named('.md'), 'earlier answers')

      // Both files of the next one get the same number. A lone PDF gets one too: under the usual name it would pass for the first report.
      const second = await run('--md', '--pdf', '--format', 'json')
      expect(second.stderr).toContain(`Saved markdown: ${path.resolve(named('-2.md'))}\n`)
      expect(second.stderr).toContain(`Saved PDF: ${path.resolve(named('-2.pdf'))}\n`)
      await run('--pdf')
      expect(files()).toEqual([named('-2.md'), named('-2.pdf'), named('-3.pdf'), named('.md')])

      // The disk fills up halfway. What is left of that file must not keep the name.
      const { writeFileSync } = fs
      const write = vi.spyOn(fs, 'writeFileSync').mockImplementation((file, data, options) => {
        if (!String(data).startsWith('# ')) return writeFileSync(file, data, options)
        writeFileSync(file, '# AI Perc', options)
        throw new Error('ENOSPC: no space left on device, write')
      })
      try {
        expect((await run('--md')).exitCode).toBe(1)
      } finally {
        write.mockRestore()
      }
      const kept = named('-20260329T120000000Z.json')
      expect(files()).toEqual([named('-2.md'), named('-2.pdf'), kept, named('-3.pdf'), named('.md')])

      // One run saves its Markdown file while this one draws its PDF, and the two must not look like one report.
      // Another takes the next name in the last moment before the PDF gets it.
      const draw = vi.spyOn(PDFDocument.prototype, 'save').mockImplementationOnce(function (this: PDFDocument) {
        fs.writeFileSync(named('-4.md'), 'answers of another run')
        return this.save()
      })
      const create = vi.spyOn(fs, 'openSync').mockImplementationOnce((file, flags) => {
        fs.writeFileSync(file as string, 'answers of another run')
        return fs.openSync(file, flags)
      })
      try {
        expect((await run('--pdf')).stdout).toContain(`PDF saved: ${path.resolve(named('-6.pdf'))}`)
      } finally {
        draw.mockRestore()
        create.mockRestore()
      }
      expect(files()).toEqual([named('-2.md'), named('-2.pdf'), kept, named('-3.pdf'), named('-4.md'), named('-5.pdf'), named('-6.pdf'), named('.md')])
      expect(fs.readFileSync(named('-5.pdf'), 'utf-8')).toBe('answers of another run')

      // Only a name from `--output` may replace a file. With both flags it is the Markdown file's, and a PDF of the same name fits it.
      expect(fs.readFileSync(named('.md'), 'utf-8')).toBe('earlier answers')
      expect((await run('--md', '--pdf', '--output', named('.md'))).stdout).toContain(`PDF saved: ${path.resolve(named('.pdf'))}`)
      expect(fs.readFileSync(named('.md'), 'utf-8')).toContain('# AI Perception Snapshot: Acme Corp')

      // The next day starts with the usual name again. Markdown under the name that the PDF would get makes the PDF take the next one.
      vi.setSystemTime(new Date('2026-12-29T00:00:00.000Z'))
      const [nextDay, second29] = ['acme-corp-snapshot-2026-12-29.pdf', 'acme-corp-snapshot-2026-12-29-2.pdf']
      expect((await run('--md', '--pdf', '--output', nextDay)).stdout).toContain(`PDF saved: ${path.resolve(second29)}`)
      expect(fs.readFileSync(nextDay, 'utf-8')).toContain('# AI Perception Snapshot: Acme Corp')

      // A file name keeps the letters of every script, but only as many as fit.
      const long = await invokeCli(['snapshot', 'विजेट 24 '.repeat(20), '--domain', 'acme.example.com', '--md', '--format', 'json'])
      expect(long.exitCode).toBeUndefined()
      const [name] = files().filter(file => file.startsWith('विजेट'))
      expect(name).toBe(`${'विजेट-24-'.repeat(5)}विजेट-snapshot-2026-12-29.md`)
      expect(long.stderr.trim()).toBe(`Saved markdown: ${path.resolve(name!)}`)
    } finally {
      vi.useRealTimers()
      process.chdir(originalCwd)
    }
  })

  it('creates a markdown report at --output path', async () => {
    const mdPath = path.join(tmpDir, 'new-folder', 'acme-report.md')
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
          message: expect.stringMatching(/taken\.pdf: EISDIR.*The full report is in .+\/taken-20260329T120000000Z\.json\. Running the command again would pay for new answers\.$/),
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

      const lacking = await invokeCli(['snapshot', LACKING_FIELDS.companyName, '--domain', 'acme.example.com', '--output', 'lacking.md', '--format', 'text'])
      expect(lacking.exitCode).toBe(1)
      const answers = fs.readdirSync(tmpDir).filter(name => name.startsWith('lacking-'))
      expect(answers.map(name => JSON.parse(fs.readFileSync(name, 'utf-8')))).toEqual([LACKING_FIELDS])

      // A full disk behind stdout, or a reader that has gone. Node says so only to those who listen for it.
      const pdf = path.resolve('acme.pdf')
      let pdfCameFirst = false
      const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(((_text: string, done: () => void) => {
        pdfCameFirst ||= fs.existsSync(pdf)
        process.nextTick(() => {
          process.stdout.emit('error', new Error('ENOSPC: no space left on device, write'))
          done()
        })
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
        const records = (await invokeCli([...args, '--output', 'acme.pdf', '--pdf', '--format', 'json'])).stderr.trim().split('\n')
        expect(records.map(record => JSON.parse(record))).toEqual([SNAPSHOT_FIXTURE, { error: expect.objectContaining({ code: 'SNAPSHOT_SAVE_FAILED' }) }])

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
        // Windows can start a program without any stdout at all.
        stat.mockImplementationOnce(() => { throw new Error('EBADF: bad file descriptor, fstat') })
        const none = await invokeCli([...args, '--output', 'none.md', '--format', 'json'])
        for (const [name, { exitCode, stderr }] of Object.entries({ half, none })) {
          expect(exitCode).toBe(1)
          expect(JSON.parse(stderr)).toMatchObject({
            error: { details: { failed: [{ file: 'stdout' }], saved: [path.resolve(`${name}.md`), path.resolve(`${name}-20260329T120000000Z.json`)] } },
          })
        }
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
      // As pasted from elsewhere: a two-part é, a line break, a typographic hyphen and an invisible space.
      query: 'best cafe\u0301\nin the old\u2010town, with wid\u200Bgets',
      competitor: 'Bäckerei Groß',
      cover: ['Café Müller', 'acme.example.com'],
      printed: [`Café Müller ${MENTIONED}`, 'Provider Comparison best café in the old-town, with widgets', 'Bäckerei Groß'],
      fonts: HELVETICA,
    },
    {
      companyName: 'Acme Corp',
      // Helvetica has no raised 6. Spelled out there, a million would read as 106.
      query: 'widgets that last 10⁶ cycles',
      competitor: 'WidgetCo',
      cover: ['Acme Corp', 'acme.example.com'],
      printed: ['widgets that last 10⁶ cycles'],
      fonts: DEJAVU,
    },
    {
      companyName: 'Acme Corp',
      // Neither typeface has these units. Only DejaVu Sans has the Greek letter that one is made of.
      // Without its circle, the footnote sign would turn $5 into $511.
      query: 'widgets below 50 ㎍/㎥ for $5⑪',
      competitor: 'WidgetCoⓇ ㈜ 🇰🇷',
      cover: ['Acme Corp', 'acme.example.com'],
      printed: ['widgets below 50 μg/m3 for $5(11)', 'recommended instead: WidgetCo(R) ([Korean text]) [symbol]'],
      fonts: DEJAVU,
    },
    {
      companyName: 'Łódź Dental',
      // Wider than the page, so it has to continue on a second line.
      // The styled digits of 24/7 are in the regular weight only, and a query is printed in bold. PRO is the other way round.
      query: 'gdzie w Łodzi znaleźć dobrego dentystę, który przyjmuje dzieci i pracuje także w sobotę rano, \u{1D7E4}\u{1D7E6}/\u{1D7E9}',
      competitor: 'Zdrowy Uśmiech \u{1D5E3}\u{1D5E5}\u{1D5E2}',
      cover: ['Łódź Dental', 'acme.example.com'],
      printed: [
        `Łódź Dental ${MENTIONED}`,
        'gdzie w Łodzi znaleźć dobrego dentystę, który przyjmuje dzieci i pracuje także w sobotę rano, 24/7',
        'Zdrowy Uśmiech PRO',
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
      // The typeface lacks the letter \u06C0 and has its two parts. The rial sign is one character that stands for a word.
      competitor: 'نمونه\u200Cسازان نمون\u06C0 / بہترین کلینک ہے / פרי/خوخ at ۵۰ \uFDFC',
      cover: [fromTheLeft('شركة المثال'), 'acme.example.com'],
      printed: [
        // An English sentence keeps its order around an Arabic name, and an Arabic query around an English one.
        `${fromTheLeft('شركة المثال')} ${MENTIONED}`,
        `${fromTheLeft('في دبي \u2215 الشارقة')} (HubSpot Marketing Hub) ${fromTheLeft('أفضل بديل')}`,
        `recommended instead: ${fromTheLeft('نمونهسازان نمون\u06D5\u0654')} / [Arabic-script text] / ${fromTheLeft('פרי/خوخ')} at ۵۰ ${fromTheLeft('ریال')}`,
      ],
      // A joined letter has a shape for each place in a word. The mark above leaves the first word its last-letter shape.
      shapes: [['ل', 2], ['ا', 2], ['خ', 2], ['ه', 1]],
      fonts: DEJAVU,
    },
    {
      // A paragraph with nothing but the name goes by the name's own first letter, the sentence about it by the sentence's.
      // Wide letters are characters of their own. The typeface lacks them and has the plain ones.
      companyName: 'מרפאת חיוך (Smile ＴＬＶ)',
      // The same two signs in both directions: they swap places here, and must not in the English name below.
      query: 'מרפאה (Smile Tel Aviv) מומלצת 24 ?!',
      competitor: 'Smile & Co ?!',
      cover: [`(Smile TLV) ${fromTheLeft('מרפאת חיוך')}`, 'acme.example.com'],
      printed: [
        `${fromTheLeft('מרפאת חיוך')} (Smile TLV) ${MENTIONED}`,
        `!? 24 ${fromTheLeft('מומלצת')} (Smile Tel Aviv) ${fromTheLeft('מרפאה')}`,
        'recommended instead: Smile & Co ?!',
      ],
      fonts: DEJAVU,
    },
    {
      // No typeface in the package has these letters. The domain stands in for the name.
      companyName: '東京ウィジェット',
      // The wide comma turns into a plain one, which must not cut a sentence into a row of labels.
      query: '東京で，一番おすすめの ウィジェット会社、2026年版！',
      competitor: 'ウィジェット商会 (Widget\u2011Shokai) ✅ / 위젯 / วิดเจ็ต / ᏣᎳᎩ / ＡＣＭＥ',
      cover: ['acme.example.com'],
      printed: [
        `acme.example.com ${MENTIONED}`,
        'Query 1: [Japanese text] 2026 [Chinese or Japanese text]!',
        'recommended instead: [Japanese text] (Widget-Shokai) [symbol] / [Korean text] / [Thai text] / [text in another script] / ACME',
      ],
      fonts: HELVETICA,
    },
  ])('prints a report about $companyName', async ({ companyName, query, competitor, cover, printed, shapes = [], fonts }) => {
    const answer = { ...SNAPSHOT_FIXTURE.queryResults[0]!.providerResults[0]!, recommendedCompetitors: [competitor] }
    const bytes = await drawSnapshotPdf({
      ...SNAPSHOT_FIXTURE,
      companyName,
      queries: [query],
      queryResults: Array.from({ length: 12 }, (_, index) => ({
        query,
        // A link has no space to break at, and must still stay on the page. Its length makes the page breaks fall in different places.
        providerResults: [{ ...answer, accuracyNotes: `See https://acme.example.com/${'reviews/'.repeat(5 * index)}` }],
      })),
      summary: { ...SNAPSHOT_FIXTURE.summary, visibilityGap: `${companyName} ${MENTIONED}`, topCompetitors: [{ name: competitor, count: 1 }, { name: TWO_LINES, count: 1 }] },
    })
    const page = await readPrintedPdf(bytes)

    expect(page.title).toBe(`${companyName} AI Perception Snapshot`)
    expect(page.lines.slice(1, page.lines.findIndex(line => line.startsWith('Generated:')))).toEqual(cover)
    for (const text of printed) expect(page.lines.join(' ')).toContain(text)
    expect(shapes.map(([letter]) => [letter, page.shapesOf(letter as string)])).toEqual(shapes)
    expect(page.rightEdge).toBeLessThanOrEqual(612 - 48)
    expect(page.bottomEdge).toBeGreaterThanOrEqual(48)
    expect(page.struck).toEqual([])
    // Two heads, one audit factor and two competitors. Without a cell or a line, nothing could be struck.
    expect(page.cells).toBe(5 + 3 + 4)
    expect(page.rules).toBeGreaterThan(12)
    expect(page.fonts).toEqual(fonts)
    // Only the letters it uses go into the file. The whole typeface would make it 1.5 MB.
    expect(bytes.length).toBeLessThan(200_000)
  })

  it('leaves no heading and no line alone at the foot of a page', async () => {
    const { audit, summary, queryResults: [first, last] } = SNAPSHOT_FIXTURE
    // The most that the room below a heading has to hold: a table whose first row has two lines.
    // With two answers to the last query, the closing line comes as close to the foot as it can.
    const long = {
      ...SNAPSHOT_FIXTURE,
      audit: { ...audit, summary: `${audit.summary} ${TWO_LINES}` },
      queryResults: [first!, { ...last!, providerResults: [...last!.providerResults, ...last!.providerResults] }],
      summary: { ...summary, topCompetitors: [{ name: TWO_LINES, count: 1 }, summary.topCompetitors[1]!] },
    }
    for (const report of [SNAPSHOT_FIXTURE, long]) {
      // Each action moves the rest of the report 16 points down, until every section has crossed the foot of the first page.
      for (let actions = 0; actions < 25; actions++) {
        const recommendedActions = Array<string>(actions).fill('Add Organization schema.')
        const page = await readPrintedPdf(await drawSnapshotPdf({ ...report, summary: { ...report.summary, recommendedActions } }))
        expect({ actions, leftAlone: page.leftAlone }).toEqual({ actions, leftAlone: [] })
        // Five lines part the sections and one follows every query. Only a page break may take the place of one.
        expect(page.rules + page.pages - 1).toBeGreaterThanOrEqual(5 + report.queryResults.length)
      }
    }
  })
})
