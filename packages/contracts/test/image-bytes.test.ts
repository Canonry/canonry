import { expect, test } from 'vitest'
import { detectImageMimeType } from '../src/image-bytes.js'

test.each([
  ['89504e470d0a1a0a', 'image/png'], ['ffd8ff', 'image/jpeg'],
  ['524946460000000057454250', 'image/webp'], ['474946383961', 'image/gif'],
  ['474946383761', 'image/gif'], ['524946460000000057415645', null],
] as const)('identifies image signature %s and rejects incomplete signatures', (hex, mime) => {
  const bytes = Buffer.from(hex, 'hex')
  expect(detectImageMimeType(bytes)).toBe(mime)
  expect(detectImageMimeType(bytes.subarray(0, -1))).toBeNull()
})
