import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  filterBrandedSeedCandidates,
  seedCollapseWarning,
} from '@canonry/canonry-contracts'
import { dedupeStrings, pickCanonicalsWithStats } from '../src/discovery/orchestrate.js'

/**
 * Discovery quality-regression replay suite.
 *
 * Each fixture is a REAL captured seed session (raw candidates + their
 * embedding vectors + golden expectations computed at capture time by
 * scripts/capture-discovery-replay-fixtures.ts). The suite replays the full
 * deterministic seed pipeline — brand filter → exact dedup → cosine
 * clustering → representative pick → collapse warning — with ZERO provider
 * calls, so any change to that chain shows up as a diff against real data
 * from five distinct ICP shapes.
 *
 * Two assertion tiers:
 *  - GOLDEN equality: same code + same inputs must reproduce the captured
 *    outputs exactly. A deliberate logic change regenerates fixtures via the
 *    capture script IN THE SAME PR, with the diff reviewed — never loosen an
 *    assertion to make it pass.
 *  - INVARIANTS: quality floors that must hold for every healthy shape no
 *    matter how the logic evolves (enough canonicals to pass the platform
 *    gate, no collapse warning, bounded brand leakage).
 */
const FIXTURE_DIR = path.join(__dirname, 'fixtures', 'discovery-replay')

interface ReplayFixture {
  project: { name: string; brandNames: string[]; canonicalDomains: string[] }
  seedRawCandidates: string[]
  embeddings: Record<string, number[]>
  expectedReplay: {
    dedupThreshold: number
    brandDroppedCount: number
    postFilterCount: number
    canonicalCount: number
    canonicals: string[]
    clusterMinSims: number[]
    bandPairFraction: number | null
    warning: string | null
  }
}

const fixtures = fs
  .readdirSync(FIXTURE_DIR)
  .filter((f) => f.endsWith('.json'))
  .map((f) => ({ file: f, fixture: JSON.parse(fs.readFileSync(path.join(FIXTURE_DIR, f), 'utf8')) as ReplayFixture }))

/** The platform's absolute canonical floor (checkDiscoverySession). A healthy
 *  captured shape regressing below it means real paid runs would start dying. */
const PLATFORM_CANONICAL_FLOOR = 8

describe('discovery seed pipeline replay (captured real sessions, no provider calls)', () => {
  it.each(fixtures)('reproduces the golden capture and meets quality thresholds for $file', async ({ fixture }) => {
    const { kept, droppedBranded } = filterBrandedSeedCandidates({
      candidates: fixture.seedRawCandidates,
      brandNames: fixture.project.brandNames,
      canonicalDomains: fixture.project.canonicalDomains,
    })
    const deduped = dedupeStrings(kept)
    const { canonicals, stats } = await pickCanonicalsWithStats(
      deduped,
      { embed: async (qs) => qs.map((q) => fixture.embeddings[q]!) },
      fixture.expectedReplay.dedupThreshold,
    )

    expect(droppedBranded.length).toBe(fixture.expectedReplay.brandDroppedCount)
    expect(deduped.length).toBe(fixture.expectedReplay.postFilterCount)
    expect(canonicals).toEqual(fixture.expectedReplay.canonicals)
    expect(stats.perClusterMinSimilarity).toEqual(fixture.expectedReplay.clusterMinSims)
    expect(stats.bandPairFraction).toBe(fixture.expectedReplay.bandPairFraction)

    expect(canonicals.length).toBeGreaterThanOrEqual(PLATFORM_CANONICAL_FLOOR)
    expect(seedCollapseWarning({
      seedCountRaw: deduped.length,
      canonicalCount: canonicals.length,
      dedupThreshold: fixture.expectedReplay.dedupThreshold,
    })).toBeNull()
    expect(droppedBranded.length / fixture.seedRawCandidates.length).toBeLessThanOrEqual(0.2)
  })
})
