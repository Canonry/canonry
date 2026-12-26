import { expect } from 'vitest'
import { measurementDiscoveryIdentity, type MeasurementDraftAuthoring, type MeasurementDraftResponse } from '@canonry/canonry-contracts'
import type { QueryDto } from '@canonry/canonry-api-client'

export const NOW = '2026-08-02T12:00:00.000Z'
export const QUERIES: QueryDto[] = [
  { id: 'q-nearby', query: 'event venues nearby', createdAt: NOW },
  { id: 'q-private', query: 'private event spaces', createdAt: NOW },
]

export type Draft = NonNullable<MeasurementDraftResponse['draft']>
export type DraftTarget = MeasurementDraftAuthoring['targets'][number]
type DraftGroup = MeasurementDraftAuthoring['groups'][number]

/** "Property 001", with a page of its own in the folder /properties/. */
export function property(index: number, status: DraftTarget['status'] = 'included', folder = 'properties'): DraftTarget {
  const suffix = String(index).padStart(3, '0')
  const url = `https://portfolio.example/${folder}/property-${suffix}`
  return {
    stableKey: `property-${suffix}`,
    label: `Property ${suffix}`,
    status,
    aliases: [`Property ${suffix}`],
    urlMatchers: [url],
    source: 'sitemap',
    discoveredUrl: url,
    discoveryIdentity: measurementDiscoveryIdentity({ host: 'portfolio.example', pathTemplate: `/${folder}/{slug}`, slug: `property-${suffix}` }),
  }
}

export function group(name: string, targetKeys: string[], competitors: string[] = []): DraftGroup {
  return {
    stableKey: `group-${name.toLowerCase()}`,
    label: name,
    targetKeys,
    competitors: competitors.map(domain => ({ stableKey: `competitor-${domain}`, label: domain, domain, aliases: [] })),
  }
}

export function draftFixture({ targets = [], assignedQueryIds = [], groups = [], baseActiveRevision = null }: {
  targets?: DraftTarget[]
  /** Checked for every one of the Properties. */
  assignedQueryIds?: string[]
  groups?: DraftGroup[]
  baseActiveRevision?: number | null
} = {}): Draft {
  const editor = { kind: 'user' as const, id: 'user-editor', label: 'Editor' }
  return {
    id: 'draft-synthetic',
    projectId: 'project-synthetic',
    schemaVersion: 2,
    baseActiveVersionId: baseActiveRevision === null ? null : `version-${baseActiveRevision}`,
    baseActiveRevision,
    authoring: {
      defaultContext: { providers: ['gemini'], models: { gemini: 'gemini-test' }, locations: [] },
      targets,
      assignments: targets.flatMap(target => assignedQueryIds.map(queryId => ({
        targetKey: target.stableKey, queryId, queryClass: 'non-brand' as const, classificationSource: 'rule' as const,
      }))),
      groups,
    },
    createdBy: editor,
    updatedBy: editor,
    createdAt: NOW,
    updatedAt: NOW,
  }
}

/** Customers read Properties, queries and markets. These are the setup's own words for them. */
export function expectNoInternalWords(text = document.body.textContent): void {
  expect(text).not.toMatch(/\b(?:targets?|edges?|nodes?|manifests?|revisions?|checksums?|stablekeys?)\b/i)
}
