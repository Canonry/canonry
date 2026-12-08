import { expect, test } from 'vitest'
import { inspectWebflowImage } from '../src/webflow-assets.js'

// Headers through the dimension fields, without encoded pixels.
test.each([
  ['png', '89504e470d0a1a0a0000000d494844520000032000000258', 800, 600],
  ['jpeg', 'ffd8ffe0000a0000000000000000ffc00008080258032001', 800, 600],
  ['webp', '524946461600000057454250565038200a0000001000009d012a20035802', 800, 600],
  ['webp', '5249464611000000574542505650384c050000002f1fc39500', 800, 600],
  ['webp', '524946461600000057454250565038580a000000100000001f0300570200', 800, 600],
  ['webp', '524946461600000057454250565038580a00000010000000000001000000', 65537, 1],
] as const)('reads %s dimensions for header %s', (format, hex, width, height) => {
  expect(inspectWebflowImage(Buffer.from(hex, 'hex'), 'cover.' + format))
    .toEqual({ format, mimeType: 'image/' + format, width, height })
})

test('rejects incomplete extended WebP dimensions and mismatched extensions', () => {
  const header = Buffer.from('524946461600000057454250565038580a000000100000001f0300570200', 'hex')
  expect(inspectWebflowImage(header.subarray(0, 29), 'cover.webp')).toBeNull()
  expect(inspectWebflowImage(header, 'cover.jpg')).toBeNull()
})
