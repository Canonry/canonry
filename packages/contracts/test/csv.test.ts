import fc from 'fast-check'
import { expect, test } from 'vitest'
import { parseCsvRecords } from '../src/csv.js'

const fail = (message: string) => { throw new Error(message) }

test('ignores physical blanks without dropping quoted empties, multiline fields or trailing delimiters', () => {
  const token = fc.constantFrom('Downtown', 'Unit 3', ',', '"', '\n', '\r\n', 'é', ' ')
  const cell = fc.array(token, { maxLength: 12 }).map(parts => parts.join(''))
  fc.assert(fc.property(cell, cell, (name, description) => {
    const quote = (text: string) => `"${text.replaceAll('"', '""')}"`
    const input = `\ufeffname,description\r\n${quote(name)},${quote(description)}\r\n\r\n""\r\n,`
    expect(parseCsvRecords(input, fail).map(row => row.fields)).toEqual([
      ['name', 'description'], [name, description], [''], ['', ''],
    ])
  }), { seed: 72, numRuns: 12, examples: [['cat', 'line 1\n"line 2"'], ['', 'a,b']] })
})

test.each(['"open', '"closed"trailing', 'mid"quote', 'bare\rreturn'])('rejects ambiguous CSV %j before import', input => {
  expect(() => parseCsvRecords(input, fail)).toThrow(/CSV/)
})
