import { expect, test } from 'vitest'
import { parseCsvRecords } from '../src/csv.js'

const fail = (message: string) => { throw new Error(message) }

test('ignores physical blank lines but keeps multiline fields, quoted empty records and trailing delimiters', () => {
  const records = parseCsvRecords('\ufeffname,description\r\n"cat","line 1\n""line 2"""\r\n\r\n""\r\n,', fail)
  expect(records.map(row => row.fields)).toEqual([['name', 'description'], ['cat', 'line 1\n"line 2"'], [''], ['', '']])
})

test.each(['"open', '"closed"trailing', 'mid"quote', 'bare\rreturn'])('rejects ambiguous CSV %j before import', input => {
  expect(() => parseCsvRecords(input, fail)).toThrow(/CSV/)
})
