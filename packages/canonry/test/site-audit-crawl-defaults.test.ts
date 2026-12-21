import { DEFAULT_SITE_CRAWL_LIMITS } from '@canonry/agent-readiness'
import { SITE_AUDIT_DEFAULT_MAX_DEPTH, siteAuditRunRequestSchema } from '@canonry/canonry-contracts'
import { expect, test } from 'vitest'
import manifest from '../package.json' with { type: 'json' }

test('the named default crawl depth is the one the crawler actually applies', () => {
  // The dashboard labels an unset depth with this number. If the crawler's
  // default moves and this does not, that label lies.
  expect(SITE_AUDIT_DEFAULT_MAX_DEPTH).toBe(DEFAULT_SITE_CRAWL_LIMITS.maxDepth)
  // A range would let an install score sites with an engine this release never ran.
  expect(manifest.dependencies['@canonry/agent-readiness']).toMatch(/^\d+\.\d+\.\d+$/)
})

test('the deepest dashboard choice is a depth the run request accepts', () => {
  expect(siteAuditRunRequestSchema.safeParse({ maxDepth: 100 }).success).toBe(true)
  expect(siteAuditRunRequestSchema.safeParse({ maxDepth: 101 }).success).toBe(false)
})
