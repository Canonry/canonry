import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import {
  SeoRunStatuses, SeoScopeKinds, SeoTargetKinds,
  type SeoContext, type SeoProfile, type SeoProfileInput, type SeoRun,
} from '@canonry/canonry-contracts'
import {
  getApiV1ProjectsByNameSeoProfilesByIdOptions,
  getApiV1ProjectsByNameSeoProfilesOptions,
  putApiV1ProjectsByNameSeoProfilesByIdMutation,
} from '@canonry/canonry-api-client/react-query'
import { heyClient } from '../../api.js'
import { asyncHandler } from '../../lib/async-handler.js'
import { extractApiErrorInfo } from '../../lib/extract-error-message.js'
import { invalidateProjectQueryDomain } from '../../queries/query-invalidation.js'
import { Button } from '../ui/button.js'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '../ui/sheet.js'
import { SITE_RANKINGS, supportedReports } from './RankingsSetup.js'

/** Why a page with search data has no rankings, which decides what the reader can do about it. */
type MissingRankings = 'old-update' | 'not-read' | 'none-found' | 'next-update' | 'add' | 'ask' | 'one-part' | 'not-supplied'

/** The reports that would fill in the rankings. A site's totals need a whole domain, not one host. */
function rankingsToAdd(profile: SeoProfile, context: SeoContext) {
  const connection = context.connections.find(item => item.id === profile.connectionId)
  const scope = context.scopes.find(item => item.kind === SeoScopeKinds.project)
  const wholeDomains = profile.targets.every(target => target.kind === SeoTargetKinds.domain && target.includeSubdomains)
  return supportedReports(connection, scope).filter(report => SITE_RANKINGS.includes(report) && (wholeDomains || report === SITE_RANKINGS[0]))
}

function missingRankings({ profile, context, evidenceRun, oldUpdate, mayAdd }: {
  profile: SeoProfile
  context: SeoContext
  evidenceRun: SeoRun | null
  oldUpdate: boolean
  mayAdd: boolean
}): MissingRankings {
  if (oldUpdate) return 'old-update'
  if (evidenceRun && SITE_RANKINGS.some(report => evidenceRun.capabilities.includes(report))) {
    return evidenceRun.failedTasks > 0 || evidenceRun.status === SeoRunStatuses.partial ? 'not-read' : 'none-found'
  }
  if (SITE_RANKINGS.some(report => profile.capabilities.includes(report))) return 'next-update'
  if (profile.scope.kind !== SeoScopeKinds.project) return 'one-part'
  // An install that lists no accounts to this reader cannot say what they supply.
  if (context.connections.length > 0 && rankingsToAdd(profile, context).length === 0) return 'not-supplied'
  return mayAdd && context.connections.length > 0 ? 'add' : 'ask'
}

function explanation(reason: MissingRankings, site: string): string {
  switch (reason) {
    case 'old-update': return 'This update saved no rankings.'
    case 'not-read': return 'The last update could not read all of them.'
    case 'none-found': return `The last update found no searches that ${site} ranks for.`
    case 'next-update': return 'They come with the next update.'
    case 'add': return `Add them to see the searches ${site} ranks for, its position and its estimated visits over time.`
    case 'ask': return 'They are not part of this report yet. An administrator can add them.'
    case 'one-part': return 'This report covers one part of the project. Rankings are read for the whole site.'
    case 'not-supplied': return 'The search data account this report uses does not supply them.'
    default: { const unknown: never = reason; return unknown }
  }
}

/**
 * What the SEO page says in place of its Overview when an update saved other reports but no rankings.
 * Adding them saves the settings for free. The update panel that follows names the size before anything is paid.
 */
export function SeoMissingRankings({ projectName, site, profile, context, evidenceRun, oldUpdate, mayAdd, onUpdate }: {
  projectName: string
  site: string
  profile: SeoProfile
  context: SeoContext
  evidenceRun: SeoRun | null
  oldUpdate: boolean
  /** The reader may save search settings and start a paid update. */
  mayAdd: boolean
  onUpdate: () => void
}) {
  const [open, setOpen] = useState(false)
  const reason = missingRankings({ profile, context, evidenceRun, oldUpdate, mayAdd })
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-8 gap-y-4 border-y border-(--line-row) py-5">
      <div className="min-w-0 max-w-[640px]">
        <h2 className="text-copy-15-strong text-primary">No Google rankings saved</h2>
        <p className="mt-0.5 text-copy-14 text-secondary [overflow-wrap:anywhere]">{explanation(reason, site)}</p>
      </div>
      {reason === 'add' && <Button type="button" size="lg" variant="outline" onClick={() => setOpen(true)}>Add rankings</Button>}
      {reason === 'add' && (
        <AddRankingsSheet
          open={open}
          onOpenChange={setOpen}
          projectName={projectName}
          site={site}
          profile={profile}
          context={context}
          onSaved={() => { setOpen(false); onUpdate() }}
        />
      )}
    </div>
  )
}

function AddRankingsSheet({ open, onOpenChange, projectName, site, profile, context, onSaved }: {
  open: boolean
  onOpenChange: (open: boolean) => void
  projectName: string
  site: string
  profile: SeoProfile
  context: SeoContext
  onSaved: () => void
}) {
  const queryClient = useQueryClient()
  const [error, setError] = useState<string | null>(null)
  const save = useMutation({ ...putApiV1ProjectsByNameSeoProfilesByIdMutation({ client: heyClient }), meta: { skipGlobalErrorToast: true } })

  const submit = async () => {
    setError(null)
    const path = { name: projectName }
    try {
      // The newest settings, so an edit made elsewhere is kept.
      const saved = await queryClient.fetchQuery({
        ...getApiV1ProjectsByNameSeoProfilesByIdOptions({ client: heyClient, path: { ...path, id: profile.id } }), staleTime: 0,
      })
      const { id: _id, revision, createdAt: _createdAt, updatedAt: _updatedAt, ...settings } = saved
      const input: SeoProfileInput = {
        ...settings,
        targets: saved.targets.length > 0 ? saved.targets : [{ kind: SeoTargetKinds.domain, value: site, includeSubdomains: true }],
        capabilities: [...new Set([...saved.capabilities, ...rankingsToAdd(saved, context)])],
      }
      const updated = await save.mutateAsync({ path: { ...path, id: profile.id }, body: { profile: input, expectedRevision: revision } })
      queryClient.setQueryData(
        getApiV1ProjectsByNameSeoProfilesOptions({ client: heyClient, path }).queryKey,
        existing => existing && { profiles: existing.profiles.map(item => (item.id === updated.id ? updated : item)) },
      )
      onSaved()
    } catch (cause) {
      const { code, message } = extractApiErrorInfo(cause)
      if (code === 'CONFLICT') await invalidateProjectQueryDomain(queryClient, 'seo', { projectName })
      setError(`Could not add rankings: ${message}`)
    }
  }

  return (
    <Sheet open={open} onOpenChange={next => { setError(null); onOpenChange(next) }}>
      <SheetContent variant="beside">
        <SheetHeader className="border-b border-(--line-row) pb-4">
          <SheetTitle>Add rankings</SheetTitle>
          <SheetDescription>Nothing is charged in this step.</SheetDescription>
        </SheetHeader>
        <div className="-mx-1 flex-1 space-y-6 overflow-y-auto px-1 py-6">
          <div className="space-y-1">
            <p className="text-copy-14 text-secondary">Site</p>
            <p className="text-copy-15-strong text-primary [overflow-wrap:anywhere]">{profile.targets[0]?.value ?? site}</p>
          </div>
          <div className="space-y-1">
            <p className="text-copy-15-strong text-primary">Your rankings</p>
            <p className="text-copy-14 text-secondary">The searches this site shows up for on Google, with the position, the page and the estimated visits.</p>
          </div>
          <p className="text-copy-14 text-secondary">Every later update reads them too, scheduled ones included, so each one costs more. The next step shows the size before you start.</p>
          {error && <p role="alert" className="text-copy-14 text-negative">{error}</p>}
        </div>
        <footer className="flex items-center gap-3 border-t border-(--line-row) pt-4">
          <Button type="button" size="lg" disabled={save.isPending} onClick={asyncHandler(submit)}>{save.isPending ? 'Saving…' : 'Continue'}</Button>
          <Button type="button" size="lg" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
        </footer>
      </SheetContent>
    </Sheet>
  )
}
