export interface CsvRecord {
  readonly fields: readonly string[]
  readonly physicalBlank: boolean
}

/**
 * A small strict RFC-style parser. A logical CSV record, rather than a physical
 * line, is what later becomes the stable one-based `dataRow` number.
 */
export function parseCsvRecords(value: string, fail: (message: string, details?: Record<string, unknown>) => never): readonly CsvRecord[] {
  const source = value.charCodeAt(0) === 0xfeff ? value.slice(1) : value
  if (!source) return []

  const records: CsvRecord[] = []
  let fields: string[] = []
  let field = ''
  let inQuotes = false
  let closedQuote = false
  let recordHasInput = false
  let recordHasStructure = false

  const endRecord = () => {
    fields.push(field)
    records.push({
      fields,
      physicalBlank: !recordHasStructure && fields.length === 1 && fields[0]!.trim().length === 0,
    })
    fields = []
    field = ''
    closedQuote = false
    recordHasInput = false
    recordHasStructure = false
  }

  for (let index = 0; index < source.length; index += 1) {
    const character = source[index]!
    if (inQuotes) {
      if (character === '"') {
        if (source[index + 1] === '"') {
          field += '"'
          index += 1
        } else {
          inQuotes = false
          closedQuote = true
        }
      } else {
        field += character
      }
      recordHasInput = true
      continue
    }

    if (closedQuote) {
      if (character === ',') {
        fields.push(field)
        field = ''
        closedQuote = false
        recordHasInput = true
        continue
      }
      if (character === '\n') {
        endRecord()
        continue
      }
      if (character === '\r' && source[index + 1] === '\n') {
        index += 1
        endRecord()
        continue
      }
      fail('CSV has text after a closing quote before the next delimiter.', { index })
    }

    if (character === '"') {
      if (field.length > 0) {
        fail('CSV quotes must begin at the start of a field.', { index })
      }
      inQuotes = true
      recordHasInput = true
      recordHasStructure = true
      continue
    }
    if (character === ',') {
      fields.push(field)
      field = ''
      recordHasInput = true
      recordHasStructure = true
      continue
    }
    if (character === '\n') {
      endRecord()
      continue
    }
    if (character === '\r') {
      if (source[index + 1] !== '\n') {
        fail('CSV uses a bare carriage return; use LF or CRLF line endings.', { index })
      }
      index += 1
      endRecord()
      continue
    }
    field += character
    recordHasInput = true
  }

  if (inQuotes) fail('CSV has an unterminated quoted field.')
  if (recordHasInput || fields.length > 0 || field.length > 0) endRecord()
  return records.filter(record => !record.physicalBlank)
}
