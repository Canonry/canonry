import { expect, it } from 'vitest'
import { isLocationRedirectStatus } from '../src/http-status.js'

it('redirects only on Location follow-ups, keeping cached 304s as served visits', () => {
  const statuses = Array.from({ length: 600 }, (_, status) => status)
  expect(statuses.filter(isLocationRedirectStatus)).toEqual([301, 302, 303, 307, 308])
})
