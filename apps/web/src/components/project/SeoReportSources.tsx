import { useId, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { seoProfileForConnection, type SeoContext, type SeoProfile } from '@canonry/canonry-contracts'
import { putApiV1ProjectsByNameSeoProfilesByIdMutation } from '@canonry/canonry-api-client/react-query'
import { heyClient } from '../../api.js'
import { asyncHandler } from '../../lib/async-handler.js'
import { extractErrorMessage } from '../../lib/extract-error-message.js'
import { seoReportNames } from '../../lib/seo-report-names.js'
import { addToast } from '../../lib/toast-store.js'
import { invalidateProjectQueryDomain } from '../../queries/query-invalidation.js'

/** Moves saved reports to another account that supplies all of them, says so, and reads the page again. */
export function useMoveSeoProfile(projectName: string) {
  const queryClient = useQueryClient()
  const [error, setError] = useState<string | null>(null)
  const save = useMutation({ ...putApiV1ProjectsByNameSeoProfilesByIdMutation({ client: heyClient }), meta: { skipGlobalErrorToast: true } })
  const move = async (profile: SeoProfile, connection: SeoContext['connections'][number]) => {
    const next = seoProfileForConnection(profile, connection)
    if (!next) return
    setError(null)
    try {
      await save.mutateAsync({ path: { name: projectName, id: profile.id }, body: { profile: next, expectedRevision: profile.revision } })
      const shorter = next.rankings && profile.rankings && next.rankings.depth < profile.rankings.depth
      addToast({
        tone: 'positive', title: `${seoReportNames(profile.capabilities).join(', ')} now come from ${connection.label}`,
        detail: `The next update uses it. Earlier results stay.${shorter ? ` It checks the first ${next.rankings!.depth} results instead of ${profile.rankings!.depth}.` : ''}`,
      })
    } catch (cause) {
      setError(extractErrorMessage(cause))
    }
    await invalidateProjectQueryDomain(queryClient, 'seo', { projectName })
  }
  return { move, moving: save.isPending, error }
}

/** Which account each saved set of SEO reports reads from, and a way to move it to another one. Switching buys nothing. */
export function SeoReportSources({ projectName, profiles, context }: { projectName: string; profiles: SeoProfile[]; context: SeoContext }) {
  return (
    <ul className="max-w-[640px] divide-y divide-(--line-row) border-y border-(--line-row)">
      {profiles.map(profile => <ReportSource key={profile.id} projectName={projectName} profile={profile} context={context} />)}
    </ul>
  )
}

function ReportSource({ projectName, profile, context }: { projectName: string; profile: SeoProfile; context: SeoContext }) {
  const id = useId()
  const { move, moving, error } = useMoveSeoProfile(projectName)
  const current = context.connections.find(connection => connection.id === profile.connectionId)
  const others = context.connections.filter(connection => connection.id !== profile.connectionId && seoProfileForConnection(profile, connection) !== null)
  const reports = seoReportNames(profile.capabilities).join(', ')

  async function moveTo(connectionId: string) {
    const connection = others.find(item => item.id === connectionId)
    if (connection) await move(profile, connection)
  }

  return (
    <li className="grid gap-2 py-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,16rem)] sm:items-center sm:gap-6">
      <div className="min-w-0">
        <label htmlFor={id} className="text-copy-14 text-primary">{reports}</label>
        {profile.name !== reports && <p className="text-copy-13 text-secondary [overflow-wrap:anywhere]">{profile.name}</p>}
      </div>
      {context.access.canWrite && others.length > 0 ? (
        <select
          id={id}
          value={profile.connectionId}
          disabled={moving}
          onChange={asyncHandler(event => moveTo(event.currentTarget.value))}
          className="h-10 w-full min-w-0 rounded-lg border border-(--line-control) bg-bg px-3 text-copy-14 text-primary focus:border-(--you) focus:outline-none focus:ring-1 focus:ring-(--you)"
        >
          <option value={profile.connectionId}>{current?.label ?? 'Removed account'}</option>
          {others.map(connection => <option key={connection.id} value={connection.id}>{connection.label}</option>)}
        </select>
      ) : <output id={id} className="text-copy-14 text-secondary">{current?.label ?? 'Removed account'}</output>}
      {error && <p role="alert" className="text-copy-14 text-negative sm:col-span-2">{error}</p>}
    </li>
  )
}
