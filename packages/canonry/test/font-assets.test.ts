import fs from 'node:fs'
import { expect, it } from 'vitest'

it('publishes the Geist license with the SPA assets', () => {
  const { files } = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { files: string[] }
  const notices = fs.readFileSync(new URL('../THIRD_PARTY_NOTICES.md', import.meta.url), 'utf8')
  expect(files).toEqual(expect.arrayContaining(['assets/', 'THIRD_PARTY_NOTICES.md']))
  expect(notices).toContain('Copyright 2024 The Geist Project Authors')
  expect(notices).toContain('GeistMono-Italic[wght].ttf')
  expect(notices).toContain('SIL OPEN FONT LICENSE Version 1.1')
})
