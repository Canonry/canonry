import fs from 'node:fs'
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from 'pdf-lib'
import type { SnapshotReportDto } from '@canonry/canonry-contracts'
import { factorStatusFromScore } from '@canonry/canonry-contracts'
import { formatAuditFactorScore } from './snapshot-format.js'
import { bidiFontkit, cleanText, labelGaps, lackingLetters, readsRightToLeft, RIGHT_TO_LEFT, spellOut } from './snapshot-pdf-text.js'

const PAGE_WIDTH = 612
const PAGE_HEIGHT = 792
const MARGIN = 48
/** Room for what follows a heading right away: the head of a table with a row of two lines, or a query with its first answer. */
const SECTION_START = 56
const BRAND = rgb(0.58, 0, 0)
const INK = rgb(0.1, 0.1, 0.1)
const MUTED = rgb(0.38, 0.38, 0.38)
const LINE = rgb(0.82, 0.8, 0.76)
const PASS = rgb(0.18, 0.49, 0.31)
const CAUTION = rgb(0.72, 0.45, 0.2)
const FAIL = rgb(0.7, 0.15, 0.15)

/** The regular and the bold weight a report is set in. */
type Typeface = (doc: PDFDocument) => Promise<[regular: PDFFont, bold: PDFFont]>

/** Every PDF reader has it, but only with the letters of Western Europe. */
const helvetica: Typeface = async doc => [
  await doc.embedFont(StandardFonts.Helvetica),
  await doc.embedFont(StandardFonts.HelveticaBold),
]

/** Has the rest of the Latin alphabet, Greek, Cyrillic, Arabic, Hebrew, Armenian and Georgian. No Chinese, Japanese or Korean. */
const dejaVuSans: Typeface = async doc => {
  doc.registerFontkit(bidiFontkit)
  const embed = (file: string) => doc.embedFont(fs.readFileSync(new URL(`../fonts/${file}`, import.meta.url)), { subset: true })
  return [await embed('DejaVuSans.ttf'), await embed('DejaVuSans-Bold.ttf')]
}

class PdfWriter {
  private readonly usableWidth = PAGE_WIDTH - (MARGIN * 2)
  /** What the typeface does not have, of the report's own characters and of those they are taken apart into. */
  readonly missing = new Set<string>()
  private readonly letters: ReadonlySet<number>
  private readonly companyName: string
  private page!: PDFPage
  private y = 0

  constructor(
    private readonly doc: PDFDocument,
    private readonly regular: PDFFont,
    private readonly bold: PDFFont,
    private readonly report: Pick<SnapshotReportDto, 'companyName' | 'domain'>,
  ) {
    const inBold = new Set(bold.getCharacterSet())
    this.letters = new Set(regular.getCharacterSet().filter(letter => inBold.has(letter)))
    this.companyName = spellOut(cleanText(report.companyName), this.letters)
    this.addPage()
  }

  /** Whether the typeface has every letter of the text. */
  canPrint(text: string): boolean {
    return lackingLetters(spellOut(cleanText(text), this.letters), this.letters).length === 0
  }

  /** The text in lines the typeface can print. A letter it lacks makes Helvetica throw and DejaVu Sans draw an empty box, so none may get past here. */
  private wrap(font: PDFFont, text: string, size: number, maxWidth: number): string[] {
    const clean = cleanText(text)
    const spelled = spellOut(clean, this.letters)
    for (const letter of lackingLetters(clean + spelled, this.letters)) this.missing.add(letter)
    // The reader has to know whose report this is, so the name gives way to the domain and not to a label.
    const named = this.canPrint(this.companyName) ? spelled : spelled.replaceAll(this.companyName, this.report.domain)
    const printable = labelGaps(named, this.letters)
    const lines = wrapText(font, printable, size, maxWidth)
    return readsRightToLeft(printable, this.companyName) ? lines.map(line => `${RIGHT_TO_LEFT}${line}`) : lines
  }

  addPage() {
    this.page = this.doc.addPage([PAGE_WIDTH, PAGE_HEIGHT])
    this.y = PAGE_HEIGHT - MARGIN
  }

  ensureSpace(height: number) {
    if (this.y - height < MARGIN) {
      this.addPage()
    }
  }

  heading(text: string, size = 18) {
    this.ensureSpace(size + 12)
    this.page.drawText(text, {
      x: MARGIN,
      y: this.y,
      size,
      font: this.bold,
      color: BRAND,
    })
    this.y -= size + 8
  }

  subheading(text: string, size = 12) {
    const lineHeight = size + 3
    const lines = this.wrap(this.bold, text, size, this.usableWidth)
    this.ensureSpace((lines.length * lineHeight) + 5)
    for (const line of lines) {
      this.page.drawText(line, {
        x: MARGIN,
        y: this.y,
        size,
        font: this.bold,
        color: INK,
      })
      this.y -= lineHeight
    }
    this.y -= 3
  }

  paragraph(text: string, opts?: { size?: number; color?: ReturnType<typeof rgb>; lineHeight?: number }) {
    const size = opts?.size ?? 10
    const color = opts?.color ?? INK
    const lineHeight = opts?.lineHeight ?? size + 4
    const lines = this.wrap(this.regular, text, size, this.usableWidth)
    this.ensureSpace((lines.length * lineHeight) + 4)
    for (const line of lines) {
      this.page.drawText(line, {
        x: MARGIN,
        y: this.y,
        size,
        font: this.regular,
        color,
      })
      this.y -= lineHeight
    }
    this.y -= 2
  }

  bullet(text: string) {
    const lines = this.wrap(this.regular, text, 10, this.usableWidth - 14)
    this.ensureSpace((lines.length * 14) + 2)
    this.page.drawText('-', {
      x: MARGIN,
      y: this.y,
      size: 10,
      font: this.bold,
      color: BRAND,
    })
    let first = true
    for (const line of lines) {
      this.page.drawText(line, {
        x: MARGIN + 14,
        y: this.y,
        size: 10,
        font: this.regular,
        color: INK,
      })
      this.y -= 14
      if (first) first = false
    }
    this.y -= 2
  }

  /**
   * A line across the page. Letters stand on `y` and reach up from it, so the
   * text below the line needs its own size in room, or 0 when none follows.
   */
  rule(nextSize = 18) {
    // Where the next section does not fit, the page break takes the place of the line, which would stand at the foot alone.
    if (nextSize > 0 && this.y - (nextSize + 8) * 2 - SECTION_START < MARGIN) {
      this.y = MARGIN
      return
    }
    this.page.drawLine({
      start: { x: MARGIN, y: this.y },
      end: { x: PAGE_WIDTH - MARGIN, y: this.y },
      thickness: 1,
      color: LINE,
    })
    this.y -= nextSize + 8
  }

  keyValue(label: string, value: string) {
    const size = 10
    const labelWidth = this.bold.widthOfTextAtSize(`${label}: `, size)
    this.ensureSpace(16)
    this.page.drawText(`${label}:`, {
      x: MARGIN,
      y: this.y,
      size,
      font: this.bold,
      color: INK,
    })
    const lines = this.wrap(this.regular, value, size, this.usableWidth - labelWidth - 4)
    let currentY = this.y
    for (const line of lines) {
      this.page.drawText(line, {
        x: MARGIN + labelWidth + 4,
        y: currentY,
        size,
        font: this.regular,
        color: INK,
      })
      currentY -= 14
    }
    this.y = currentY - 2
  }

  table(headers: string[], rows: string[][], widths?: number[]) {
    const columnWidths = widths ?? headers.map(() => this.usableWidth / headers.length)
    const headerHeight = 20
    this.ensureSpace(SECTION_START)

    let x = MARGIN
    for (let i = 0; i < headers.length; i++) {
      const width = columnWidths[i]!
      this.page.drawRectangle({
        x,
        y: this.y - headerHeight + 4,
        width,
        height: headerHeight,
        color: BRAND,
      })
      const lines = this.wrap(this.bold, headers[i]!, 9, width - 8)
      let lineY = this.y - 10
      for (const line of lines) {
        this.page.drawText(line, {
          x: x + 4,
          y: lineY,
          size: 9,
          font: this.bold,
          color: rgb(1, 0.98, 0.93),
        })
        lineY -= 10
      }
      x += width
    }
    this.y -= headerHeight + 4

    for (const row of rows) {
      const lineCounts = row.map((cell, index) => this.wrap(this.regular, cell, 9, columnWidths[index]! - 8).length)
      const rowHeight = Math.max(18, Math.max(...lineCounts) * 11 + 6)
      this.ensureSpace(rowHeight + 4)

      let cellX = MARGIN
      for (let i = 0; i < row.length; i++) {
        const width = columnWidths[i]!
        this.page.drawRectangle({
          x: cellX,
          y: this.y - rowHeight + 4,
          width,
          height: rowHeight,
          borderColor: LINE,
          borderWidth: 0.5,
        })
        const lines = this.wrap(this.regular, row[i]!, 9, width - 8)
        let lineY = this.y - 8
        for (const line of lines) {
          this.page.drawText(line, {
            x: cellX + 4,
            y: lineY,
            size: 9,
            font: this.regular,
            color: INK,
          })
          lineY -= 11
        }
        cellX += width
      }
      this.y -= rowHeight + 2
    }

    this.y -= 4
  }
}

export async function drawSnapshotPdf(report: SnapshotReportDto): Promise<Uint8Array> {
  const usual = await drawReport(report, helvetica)
  const wider = usual.missing.size > 0 ? await drawReport(report, dejaVuSans) : usual
  // One typeface for the whole report, and the usual one unless the other prints something it cannot.
  const { doc } = wider.missing.size < usual.missing.size ? wider : usual
  return doc.save()
}

async function drawReport(report: SnapshotReportDto, typeface: Typeface): Promise<{ doc: PDFDocument; missing: ReadonlySet<string> }> {
  const doc = await PDFDocument.create()
  doc.setTitle(`${report.companyName} AI Perception Snapshot`)
  doc.setAuthor('Canonry')
  doc.setSubject('AEO snapshot report')
  doc.setProducer('Canonry')
  doc.setCreator('Canonry')

  const [regular, bold] = await typeface(doc)
  const pdf = new PdfWriter(doc, regular, bold, report)

  renderCover(pdf, report)
  renderSummary(pdf, report)
  renderAudit(pdf, report)
  renderCompetitors(pdf, report)
  renderQueries(pdf, report)
  return { doc, missing: pdf.missing }
}

function renderCover(pdf: PdfWriter, report: SnapshotReportDto) {
  pdf.heading('AI Perception Snapshot', 24)
  pdf.paragraph(report.companyName, { size: 15, color: INK, lineHeight: 18 })
  // A name that cannot be printed already stands there as the domain.
  if (pdf.canPrint(report.companyName)) pdf.paragraph(report.domain, { size: 11, color: MUTED, lineHeight: 14 })
  pdf.rule(10)
  pdf.keyValue('Generated', new Date(report.generatedAt).toLocaleString('en-US', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }))
  pdf.keyValue('AEO Audit', `${report.audit.overallScore}/100`)
  pdf.keyValue('Visibility Gap (Citations + Mentions)', report.summary.visibilityGap)
  pdf.paragraph(report.profile.summary, { size: 11, color: INK, lineHeight: 16 })
  pdf.rule()
}

function renderSummary(pdf: PdfWriter, report: SnapshotReportDto) {
  pdf.heading('What This Means')
  for (const line of report.summary.whatThisMeans) {
    pdf.bullet(line)
  }
  pdf.subheading('Recommended Actions')
  for (const action of report.summary.recommendedActions) {
    pdf.bullet(action)
  }
  pdf.rule()
}

function renderAudit(pdf: PdfWriter, report: SnapshotReportDto) {
  pdf.heading('Audit Snapshot')
  pdf.paragraph(report.audit.summary, { size: 10, color: MUTED, lineHeight: 14 })

  const factorRows = [...report.audit.factors]
    .sort((a, b) => a.score - b.score || a.name.localeCompare(b.name))
    .slice(0, 5)
    .map(factor => [
      factor.name,
      formatAuditFactorScore(factor),
      factorStatusFromScore(factor.score),
    ])

  if (factorRows.length > 0) {
    pdf.table(['Weakest factor', 'Score / Weight', 'Status'], factorRows, [270, 120, 126])
  }
  pdf.rule()
}

function renderCompetitors(pdf: PdfWriter, report: SnapshotReportDto) {
  pdf.heading('Recommended Instead')
  if (report.summary.topCompetitors.length === 0) {
    pdf.paragraph('No clear competitor cluster was extracted from the responses.', {
      size: 10,
      color: MUTED,
    })
    pdf.rule()
    return
  }

  pdf.table(
    ['Competitor', 'Mentions'],
    report.summary.topCompetitors.map(entry => [entry.name, String(entry.count)]),
    [420, 96],
  )
  pdf.rule()
}

function renderQueries(pdf: PdfWriter, report: SnapshotReportDto) {
  pdf.heading('Provider Comparison')
  for (const [index, queryResult] of report.queryResults.entries()) {
    const { query } = queryResult
    // Queries that end up as the same label are told apart by their place in the report.
    pdf.subheading(pdf.canPrint(query) ? query : `Query ${index + 1}: ${query}`, 11)
    for (const result of queryResult.providerResults) {
      // Sources not tied to the answer: citation was not measured, never reported as missing.
      const citation = result.citationMeasured === false ? ' (citation not measured)' : ''
      const status = result.error
        ? 'error'
        : result.mentioned
          ? result.cited ? 'mentioned and cited' : `mentioned${citation}`
          : `not mentioned${citation}`
      const accuracy = result.describedAccurately === 'not-mentioned'
        ? ''
        : `; accuracy: ${result.describedAccurately}`
      const competitors = result.recommendedCompetitors.length > 0
        ? `; recommended instead: ${result.recommendedCompetitors.join(', ')}`
        : ''
      const line = `${result.displayName}: ${status}${accuracy}${competitors}`
      pdf.bullet(line)
      if (result.error) {
        pdf.paragraph(`Error: ${result.error}`, { size: 9, color: FAIL, lineHeight: 12 })
      } else if (result.accuracyNotes) {
        const color = result.describedAccurately === 'yes'
          ? PASS
          : result.describedAccurately === 'no'
            ? FAIL
            : CAUTION
        pdf.paragraph(result.accuracyNotes, { size: 9, color, lineHeight: 12 })
      }
    }
    pdf.rule(index < report.queryResults.length - 1 ? 11 : 0)
  }
}

function wrapText(font: PDFFont, text: string, size: number, maxWidth: number): string[] {
  if (!text) return ['']

  const words = text.split(' ')
  const lines: string[] = []
  let current = ''

  for (const word of words) {
    const next = current ? `${current} ${word}` : word
    if (font.widthOfTextAtSize(next, size) <= maxWidth) {
      current = next
      continue
    }

    // A word wider than the line, such as a link, is cut. Any other word comes out of the loop whole.
    if (current) lines.push(current)
    let chunk = ''
    for (const char of word) {
      const candidate = `${chunk}${char}`
      if (font.widthOfTextAtSize(candidate, size) <= maxWidth) {
        chunk = candidate
      } else {
        if (chunk) lines.push(chunk)
        chunk = char
      }
    }
    current = chunk
  }

  if (current) lines.push(current)
  return lines
}
