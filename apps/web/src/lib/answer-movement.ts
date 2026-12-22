import type { QueryClass } from '@canonry/canonry-contracts'

/**
 * Query classes for the AI Visibility cards that split by class (the trend,
 * By engine). Branded and non-brand never share a count. A project whose brand
 * identity cannot classify queries gets one `unclassified` class instead.
 */

export type VisibilityRowKey = QueryClass | 'unclassified'

export const VISIBILITY_ROW_ORDER: readonly VisibilityRowKey[] = ['non-brand', 'branded', 'unclassified']

export const VISIBILITY_ROW_LABEL: Record<VisibilityRowKey, string> = {
  'non-brand': 'Non-brand',
  branded: 'Branded',
  unclassified: 'Unclassified',
}

/** Resolves a query's class; `null` when the project cannot classify it. */
export type QueryClassLookup = (queryText: string) => QueryClass | null
