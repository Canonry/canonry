import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { getApiV1ProjectsByNameVisibilityReportOptions } from '@canonry/canonry-api-client/react-query'
import { heyClient } from '../api.js'
import { visibilityReportFirstPageQuery, type VisibilitySelectionState } from '../lib/measurement-view-url.js'
import { DEFAULT_QUERY_STALE_MS } from './query-client.js'

/**
 * The report's first page for a URL selection. The project context row and the
 * workspace below it read the same key with the same observer options, so a
 * mounted AI Visibility page makes one first-page request.
 */
export function useVisibilityReportFirstPage(projectName: string, selection: VisibilitySelectionState, { enabled }: { enabled: boolean }) {
  return useQuery({
    ...getApiV1ProjectsByNameVisibilityReportOptions({ client: heyClient, path: { name: projectName }, query: visibilityReportFirstPageQuery(selection) }),
    enabled,
    staleTime: DEFAULT_QUERY_STALE_MS,
    retry: false,
    placeholderData: keepPreviousData,
  })
}
