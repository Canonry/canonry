import type { QueryClient } from '@tanstack/react-query'

import { RunKinds, type RunKind } from '@canonry/canonry-contracts'
import {
  getApiV1ProjectsQueryKey,
  getApiV1RunsQueryKey,
} from '@canonry/canonry-api-client/react-query'

import { heyClient } from '../api.js'
import { invalidateProjectQueryDomain } from './query-invalidation.js'
import { invalidateCompetitorLandscapes } from './competitor-landscape-refresh.js'

/**
 * Map a run kind to the SDK operation prefixes it invalidates.
 *
 * When a run completes (or is queued, depending on the call site), the data
 * surfaces it touched should be marked stale so the UI re-fetches. Adding a
 * new `RunKind` variant requires extending this switch — TypeScript will
 * fail compilation at the `_exhaustive` line if a case is ever missed.
 *
 * Competitor-history invalidation is project-scoped; other domains retain
 * their existing operation-prefix invalidation rules.
 */
export function invalidateQueriesForRunKind(
  queryClient: QueryClient,
  kind: RunKind,
  projectName: string,
): void {
  // Exact-key invalidations for the two top-level lists. We do NOT prefix
  // match `'getApiV1Projects'` here because that would also invalidate
  // every per-project sub-endpoint (Bing, GSC, GA, etc.) — see the switch
  // below for the surgical per-domain invalidations.
  void queryClient.invalidateQueries({ queryKey: getApiV1RunsQueryKey({ client: heyClient }) })
  void queryClient.invalidateQueries({ queryKey: getApiV1ProjectsQueryKey({ client: heyClient }) })
  // The project page's runs list uses the PROJECT-SCOPED runs endpoint
  // (`getApiV1ProjectsByNameRuns`), not the global `/runs` list above, so it
  // must be invalidated too or the page won't refresh after a run completes.
  // `getApiV1ProjectsByNameRuns` matches only the runs sub-endpoint (there is
  // no per-project run-detail op), so the prefix is safe (not greedy).
  void invalidateProjectQueryDomain(queryClient, 'runs')

  switch (kind) {
    case RunKinds['answer-visibility']:
      // Mark every stored-history scope stale, but let the refreshed run set
      // trigger its single active read. Poll-driven completions and embeds use
      // that same revision path without requiring a notification observer.
      void invalidateCompetitorLandscapes(queryClient, projectName, 'none')
      // The headline, query evidence and By engine card share this report.
      void invalidateProjectQueryDomain(queryClient, 'visibilityReport', { projectName })
      void invalidateProjectQueryDomain(queryClient, 'queryTracking', { projectName })
      void invalidateProjectQueryDomain(queryClient, 'runPreview', { projectName })
      // No explicit `['analytics-metrics', project]` invalidation here. That
      // key's last segment is `analyticsRevision` (`VisibilityTrendSection`,
      // fed by `latestVisibilityRevision` in `use-project-dashboard.ts`).
      //
      // What the revision actually is: the createdAt + sibling run ids of the
      // NEWEST completed|partial non-probe answer-visibility sweep. That is
      // the newest member of the run set `GET /analytics/metrics` aggregates
      // (same kind / status / non-probe filters), NOT the whole set — the
      // endpoint scans all of them, the revision names only the latest.
      //
      // Why that is enough for this call site: a sweep completing is a sweep
      // becoming the newest one, so the project-scoped runs refetch above
      // rotates the revision and the chart mounts a brand-new key — one
      // fetch. A prefix invalidation on top refetched the OLD revision key
      // first, so every sweep completion cost two full-history analytics
      // scans, and the entries it marked stale are unreachable once the
      // revision moves.
      //
      // Known limit: a run that completes out of createdAt order (an older
      // run finishing after a newer one already did) joins the aggregated set
      // without changing `latestCreatedAt`, so the revision does not rotate
      // and the chart keeps the pre-completion numbers until it remounts.
      // Sibling runs of one logical multi-location sweep share a createdAt
      // and so are covered; only genuinely overlapping sweeps are not. That
      // is accepted rather than paying an extra full-history scan on every
      // sweep completion, which is the hot path here.
      return
    case RunKinds['backlink-extract']:
      return
    case RunKinds['social-monitor']:
      // The dashboard has no social reads yet; the runs refresh above covers it.
      return
    case RunKinds['web-analytics-sync']:
      // The dashboard has no web analytics reads yet; the runs refresh above covers it.
      return
    case RunKinds['social-stats-sync']:
      // The dashboard has no social post reads yet; the runs refresh above covers it.
      return
    case RunKinds['seo-sync']:
      void invalidateProjectQueryDomain(queryClient, 'seo', { projectName })
      return
    case RunKinds['site-audit']:
      void invalidateProjectQueryDomain(queryClient, 'technicalAeo')
      // The Agent Readiness trend card reads its scans through the trends read.
      void invalidateProjectQueryDomain(queryClient, 'trends', { projectName })
      // The site's own sitemaps come from the latest scan.
      void invalidateProjectQueryDomain(queryClient, 'sitemaps', { projectName })
      return
    case RunKinds['gsc-sync']:
    case RunKinds['inspect-sitemap']:
      void invalidateProjectQueryDomain(queryClient, 'gsc')
      // Indexed pages on the Search Engines card come from the trends read.
      void invalidateProjectQueryDomain(queryClient, 'trends', { projectName })
      // gsc-sync stores Google's sitemap list.
      void invalidateProjectQueryDomain(queryClient, 'sitemaps', { projectName })
      return
    case RunKinds['ga-sync']:
      void invalidateProjectQueryDomain(queryClient, 'ga')
      return
    case RunKinds['traffic-sync']:
      void invalidateProjectQueryDomain(queryClient, 'ga')
      void invalidateProjectQueryDomain(queryClient, 'traffic')
      return
    case RunKinds['bing-inspect']:
    case RunKinds['bing-inspect-sitemap']:
    case RunKinds['bing-sync']:
      void invalidateProjectQueryDomain(queryClient, 'bing')
      void invalidateProjectQueryDomain(queryClient, 'trends', { projectName })
      // bing-sync stores Bing's sitemap list.
      void invalidateProjectQueryDomain(queryClient, 'sitemaps', { projectName })
      return
    case RunKinds['aeo-discover-seed']:
    case RunKinds['aeo-discover-probe']:
      // Discovery can update the saved source classifications without changing
      // the answer-visibility run set.
      void invalidateCompetitorLandscapes(queryClient, projectName)
      return
    case RunKinds['gbp-sync']:
      void invalidateProjectQueryDomain(queryClient, 'gbp')
      return
    case RunKinds['ads-sync']:
      void invalidateProjectQueryDomain(queryClient, 'ads')
      return
    case RunKinds['google-ads-sync']:
      void invalidateProjectQueryDomain(queryClient, 'googleAds')
      void invalidateProjectQueryDomain(queryClient, 'conversionTracking')
      return
    case RunKinds['gtm-sync']:
      void invalidateProjectQueryDomain(queryClient, 'gtm')
      void invalidateProjectQueryDomain(queryClient, 'conversionTracking')
      return
    default: {
      const _exhaustive: never = kind
      return _exhaustive
    }
  }
}
