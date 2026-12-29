import { decodePDFRawStream, PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFRawStream } from 'pdf-lib'

export interface PrintedPdf {
  title: string | undefined
  pages: number
  /** Each printed line from left to right, so a right-to-left word comes out last letter first. */
  lines: string[]
  /** The typefaces used, without the random suffix an embedded font gets. */
  fonts: string[]
  /** Where the longest line ends, in points from the left. Only an embedded font says how wide it is. */
  rightEdge: number
  /** Where the lowest line stands, in points from the bottom. */
  bottomEdge: number
  /** How many lines run across the pages. */
  rules: number
  /** How many cells the tables have. */
  cells: number
  /** Texts so close to one of those that the tallest or the deepest letters of the typeface, Ẳ and ڸ, would touch it. */
  struck: string[]
  /** What ends a page although it belongs to text on the next one: a line across the page, or bold text such as a heading. */
  leftAlone: string[]
  /** How many shapes a letter is printed in. A joined script needs several; loose letters have one. */
  shapesOf: (letter: string) => number
}

interface PrintedFont {
  name: string
  /** The letters a drawn string stands for, one entry per glyph. */
  letters: (hex: string) => string[]
  /** The drawn string's width, in thousandths of the type size. */
  width: (hex: string) => number
}

const glyphsOf = (hex: string) => (hex.match(/.{4}/g) ?? []).map(code => Number.parseInt(code, 16))

/** Reads a font through the letter map and widths stored with it, or as Windows-1252 when it is a built-in one. */
function readFont(font: PDFDict): PrintedFont {
  const name = font.lookup(PDFName.of('BaseFont'), PDFName).decodeText().replace(/-\d+$/, '')
  const map = font.lookup(PDFName.of('ToUnicode'))
  if (!(map instanceof PDFRawStream)) {
    return { name, letters: hex => [...new TextDecoder('windows-1252').decode(Buffer.from(hex, 'hex'))], width: () => 0 }
  }

  const letters = new Map<number, string>()
  const source = Buffer.from(decodePDFRawStream(map).decode()).toString('latin1')
  for (const [, glyph, utf16] of source.matchAll(/<([0-9A-F]{4})> <([0-9A-F]+)>/gi)) {
    letters.set(Number.parseInt(glyph!, 16), Buffer.from(utf16!, 'hex').swap16().toString('utf16le'))
  }
  const widths = new Map<number, number>()
  const stored = font.lookup(PDFName.of('DescendantFonts'), PDFArray).lookup(0, PDFDict).lookup(PDFName.of('W'), PDFArray)
  for (let index = 0; index < stored.size(); index += 2) {
    const first = stored.lookup(index, PDFNumber).asNumber()
    const run = stored.lookup(index + 1, PDFArray)
    for (let glyph = 0; glyph < run.size(); glyph++) widths.set(first + glyph, run.lookup(glyph, PDFNumber).asNumber())
  }
  return {
    name,
    letters: hex => glyphsOf(hex).map(glyph => letters.get(glyph) ?? '\uFFFD'),
    width: hex => glyphsOf(hex).reduce((total, glyph) => total + (widths.get(glyph) ?? 0), 0),
  }
}

/**
 * Reads a PDF back the way a PDF reader does, from the finished pages and the
 * fonts inside the file, so a test sees what is printed and not what the
 * writer meant to print.
 */
export async function readPrintedPdf(bytes: Uint8Array): Promise<PrintedPdf> {
  const pdf = await PDFDocument.load(bytes)
  const fonts = new Set<string>()
  const shapes = new Map<string, Set<string>>()
  const lines: string[] = []
  const struck: string[] = []
  let rightEdge = 0
  let bottomEdge = Number.POSITIVE_INFINITY
  let ruleCount = 0
  let cellCount = 0
  const leftAlone: string[] = []

  for (const [index, page] of pdf.getPages().entries()) {
    const contents = page.node.Contents()
    const streams = contents instanceof PDFArray ? contents.asArray().map(ref => pdf.context.lookup(ref)) : [contents]
    const drawing = streams.map(stream => Buffer.from(decodePDFRawStream(stream as PDFRawStream).decode()).toString('latin1')).join('\n')

    const rules = [...drawing.matchAll(/ m\s+\S+ (\S+) l\s+S/g)].map(([, y]) => Number(y))
    const cells = [...drawing.matchAll(/ (\S+) cm(?:\s+1 0 0 1 0 0 cm)*\s+0 0 m\s+0 (\S+) l/g)].map(([, y, height]) => [Number(y), Number(y) + Number(height)])
    const edges = [...rules, ...cells.flat()]
    ruleCount += rules.length
    cellCount += cells.length

    const rows = new Map<number, Array<{ x: number; text: string; bold: boolean }>>()
    for (const [, key, size, x, y, hex] of drawing.matchAll(/\/(\S+) ([\d.]+) Tf[\s\S]*?1 0 0 1 (\S+) (\S+) Tm\s+<([0-9A-F]*)> Tj/gi)) {
      const font = readFont(page.node.Resources()!.lookup(PDFName.of('Font'), PDFDict).lookup(PDFName.of(key!), PDFDict))
      const letters = font.letters(hex!)
      fonts.add(font.name)
      letters.forEach((letter, index) => {
        const id = `${font.name} ${letter}`
        shapes.set(id, (shapes.get(id) ?? new Set()).add(hex!.slice(index * 4, index * 4 + 4)))
      })
      rightEdge = Math.max(rightEdge, Number(x) + font.width(hex!) * Number(size) / 1000)
      bottomEdge = Math.min(bottomEdge, Number(y))
      if (edges.some(line => line > Number(y) - Number(size) * 0.4 && line < Number(y) + Number(size) * 1.15)) struck.push(letters.join(''))
      rows.set(Number(y), [...(rows.get(Number(y)) ?? []), { x: Number(x), text: letters.join(''), bold: font.name.endsWith('Bold') }])
    }
    const fromTheTop = [...rows].sort(([a], [b]) => b - a)
    for (const [, row] of fromTheTop) {
      lines.push(row.sort((a, b) => a.x - b.x).map(part => part.text).join(' '))
    }
    // The last page ends with the report, unless a line is all it has.
    const [lowest, foot] = fromTheTop.at(-1) ?? [Number.POSITIVE_INFINITY, []]
    if (index < pdf.getPageCount() - 1 || foot.length === 0) {
      if (rules.some(line => line < lowest)) leftAlone.push('a line')
      if (foot.length > 0 && foot.every(part => part.bold)) leftAlone.push(foot.map(part => part.text).join(' '))
    }
  }

  return {
    title: pdf.getTitle(),
    pages: pdf.getPageCount(),
    lines,
    fonts: [...fonts].sort(),
    rightEdge,
    bottomEdge,
    rules: ruleCount,
    cells: cellCount,
    struck,
    leftAlone,
    shapesOf: letter => Math.max(0, ...[...shapes].filter(([id]) => id.endsWith(` ${letter}`)).map(([, codes]) => codes.size)),
  }
}
