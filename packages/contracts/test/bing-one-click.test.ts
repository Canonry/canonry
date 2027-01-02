import { expect, it } from 'vitest'
import { bingOneClick, isBingSignInReturnAddress } from '../src/index.js'

it('offers the one-click Bing sign-in where the service can send people back safely', () => {
  expect(bingOneClick(true, true)).toBe('ready')
  expect(bingOneClick(true, false)).toBe('needs-safe-address')
  expect(bingOneClick(false, true)).toBe('off')
  for (const [address, safe] of [
    ['https://seo.example.com/base/api/v1/bing/callback', true],
    ['http://localhost:4100/api/v1/bing/callback', true],
    ['http://canonry.localhost:4100/api/v1/bing/callback', false],
    ['http://seo.example.com/api/v1/bing/callback', false],
    ['https://seo.example.com/api/v1/google/callback', false],
    ['https://seo.example.com/api/v1/bing/callback?code=planted', false],
  ] as const) expect(isBingSignInReturnAddress(address), address).toBe(safe)
})
