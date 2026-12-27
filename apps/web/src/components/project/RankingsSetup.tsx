import { useState, type FormEvent } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Link, useRouter } from '@tanstack/react-router'
import {
  SeoCapabilities, SeoScopeKinds, SeoTargetKinds,
  type SeoCapability, type SeoContext, type SeoProfile,
} from '@canonry/canonry-contracts'
import {
  getApiV1ProjectsByNameSeoProfilesOptions,
  putApiV1ProjectsByNameSeoProfilesByIdMutation,
} from '@canonry/canonry-api-client/react-query'
import { heyClient, shouldShowDashboardResourceLinks } from '../../api.js'
import { useAccount } from '../../contexts/account-context.js'
import { asyncHandler } from '../../lib/async-handler.js'
import { DOCS_LINKS } from '../../lib/docs-links.js'
import { extractApiErrorInfo, extractErrorMessage } from '../../lib/extract-error-message.js'
import { addToast } from '../../lib/toast-store.js'
import { invalidateProjectQueryDomain } from '../../queries/query-invalidation.js'
import { EmptyState } from '../shared/EmptyState.js'
import { Field, Tick } from '../shared/SettingRows.js'
import { Button } from '../ui/button.js'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '../ui/sheet.js'

type SeoConnection = SeoContext['connections'][number]
type SeoScope = SeoContext['scopes'][number]

const REPORT_ORDER: readonly SeoCapability[] = [
  SeoCapabilities['market-rankings'],
  SeoCapabilities['ranked-keywords'],
  SeoCapabilities['keyword-metrics'],
  SeoCapabilities['domain-intelligence'],
  SeoCapabilities['competitor-discovery'],
  SeoCapabilities['keyword-gaps'],
]

/** What an account can read for one part of the project. */
export function supportedReports(connection: SeoConnection | undefined, scope: SeoScope | undefined): SeoCapability[] {
  if (!connection || !scope?.supported) return []
  return REPORT_ORDER.filter(report => connection.capabilities.includes(report) && (scope.capabilities?.includes(report) ?? true))
}

const LANGUAGE_NAMES = new Intl.DisplayNames(['en'], { type: 'language', fallback: 'none' })
const COMMON_LANGUAGES = ['en', 'es', 'fr', 'de', 'pt', 'it', 'nl', 'ja']

function languageName(code: string): string {
  try {
    return LANGUAGE_NAMES.of(code) ?? code
  } catch {
    return code
  }
}

/** The common languages, and the one in use when it is another. */
export function languageChoices(current: string): { code: string; label: string }[] {
  return [...new Set([...COMMON_LANGUAGES, ...(current ? [current] : [])])].map(code => ({ code, label: languageName(code) }))
}

/** Your rankings: the searches with their positions, and the site's totals over time. */
export const SITE_RANKINGS: readonly SeoCapability[] = [SeoCapabilities['ranked-keywords'], SeoCapabilities['domain-intelligence']]
const RIVALS = SeoCapabilities['competitor-discovery']

/** The accounts that can read where a whole site ranks, each with the reports it can save for it. */
function siteSources(context: SeoContext) {
  const scope = context.scopes.find(item => item.kind === SeoScopeKinds.project)
  return context.connections
    .map(connection => ({ connection, scope, reports: supportedReports(connection, scope) }))
    .filter(source => SITE_RANKINGS.some(report => source.reports.includes(report)))
}

/** What the empty page offers: the first step, the way to an account that can read the site, or whom to ask. */
function rankingsStart(mayUpdate: boolean, canWrite: boolean, hasSite: boolean, hasSource: boolean): 'start' | 'add-account' | 'ask-administrator' {
  if (!mayUpdate || !canWrite) return 'ask-administrator'
  return hasSite && hasSource ? 'start' : 'add-account'
}

/**
 * The SEO page before any search data. An administrator starts here with the site, a country and a language.
 * Saving those is free. The sheet that follows names the size of the update before anything is paid.
 */
export function RankingsStart({ projectName, site, context, mayUpdate, onSaved }: {
  projectName: string
  /** The project's own domain, which the first reports read whole. */
  site: string | null
  context: SeoContext
  /** The reader may start a paid update. */
  mayUpdate: boolean
  onSaved: (profile: SeoProfile) => void
}) {
  const { isAdmin } = useAccount()
  const hasRouter = Boolean(useRouter({ warn: false }) as unknown)
  const [open, setOpen] = useState(false)
  const sources = siteSources(context)
  const step = rankingsStart(mayUpdate, context.access.canWrite, site !== null, sources.length > 0)
  return (
    <>
      <EmptyState
        title="No search data yet"
        action={step === 'start' ? <Button type="button" size="lg" onClick={() => setOpen(true)}>Get search data</Button>
          : step === 'add-account' && isAdmin && hasRouter ? (
            <Button asChild size="lg"><Link to="/settings" hash="seo-sources">Add an account</Link></Button>
          ) : step === 'add-account' && shouldShowDashboardResourceLinks() && (
            <Button asChild size="lg" variant="outline">
              <a href={DOCS_LINKS.searchData} target="_blank" rel="noopener noreferrer">{sources.length ? 'See how to set it up' : 'See how to add an account'}</a>
            </Button>
          )}
      >
        See where this site ranks on Google, how many people make those searches, and which competitors rank beside it.
        {step === 'add-account' && ' Canonry reads this from a search data account, and this install has none that covers a whole site.'}
        {step === 'ask-administrator' && ' An administrator of this project can set it up.'}
      </EmptyState>
      {step === 'start' && site && <RankingsStartSheet open={open} onOpenChange={setOpen} projectName={projectName} site={site} sources={sources} onSaved={onSaved} />}
    </>
  )
}

function RankingsStartSheet({ open, onOpenChange, projectName, site, sources, onSaved }: {
  open: boolean
  onOpenChange: (open: boolean) => void
  projectName: string
  site: string
  sources: ReturnType<typeof siteSources>
  onSaved: (profile: SeoProfile) => void
}) {
  const queryClient = useQueryClient()
  const [connectionId, setConnectionId] = useState('')
  const [locationCode, setLocationCode] = useState('')
  const [languageCode, setLanguageCode] = useState('en')
  const [withRivals, setWithRivals] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const save = useMutation({ ...putApiV1ProjectsByNameSeoProfilesByIdMutation({ client: heyClient }), meta: { skipGlobalErrorToast: true } })
  const source = sources.find(item => item.connection.id === connectionId) ?? sources[0]!
  const { locations } = source.connection

  async function submit(event: FormEvent) {
    event.preventDefault()
    setError(null)
    const path = { name: projectName }
    const planRevision = source.scope?.planRevision
    try {
      const saved = await save.mutateAsync({
        path: { ...path, id: 'rankings' },
        body: {
          // Creates it, and never replaces settings that somebody else saved in the meantime.
          expectedRevision: 0,
          profile: {
            name: 'Google rankings',
            connectionId: source.connection.id,
            capabilities: [...SITE_RANKINGS, ...(withRivals ? [RIVALS] : [])].filter(report => source.reports.includes(report)),
            targets: [{ kind: SeoTargetKinds.domain, value: site, includeSubdomains: true }],
            keywords: [],
            locationCode: Number(locationCode),
            languageCode,
            limit: 100,
            scope: { kind: SeoScopeKinds.project, ...(planRevision === undefined ? {} : { expectedPlanRevision: planRevision }) },
          },
        },
      })
      onSaved(saved)
      queryClient.setQueryData(getApiV1ProjectsByNameSeoProfilesOptions({ client: heyClient, path }).queryKey, { profiles: [saved] })
    } catch (cause) {
      if (extractApiErrorInfo(cause).code === 'CONFLICT') {
        addToast({ tone: 'neutral', title: 'Already set up', detail: 'Somebody saved search settings for this project. The page shows them now.' })
        await invalidateProjectQueryDomain(queryClient, 'seo', { projectName })
      }
      setError(extractErrorMessage(cause))
    }
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent variant="beside">
        <form className="flex min-h-0 flex-1 flex-col" onSubmit={asyncHandler(submit)}>
          <SheetHeader className="border-b border-(--line-row) pb-4">
            <SheetTitle>Get search data</SheetTitle>
            <SheetDescription>Choose what to read. Nothing is charged in this step.</SheetDescription>
          </SheetHeader>
          <div className="-mx-1 flex-1 space-y-6 overflow-y-auto px-1 py-6">
            <div className="space-y-1">
              <p className="text-copy-14 text-secondary">Site</p>
              <p className="text-copy-15 text-primary [overflow-wrap:anywhere]"><span className="font-medium">{site}</span> and its subdomains</p>
            </div>
            {sources.length > 1 && (
              <Field label="Search data account" className="w-full">
                <select value={source.connection.id} onChange={event => { setConnectionId(event.target.value); setLocationCode('') }}>
                  {sources.map(({ connection }) => <option key={connection.id} value={connection.id}>{connection.label}</option>)}
                </select>
              </Field>
            )}
            <div className="grid items-start gap-5 sm:grid-cols-2">
              {locations?.length ? (
                <Field label="Country" className="w-full">
                  <select required value={locationCode} onChange={event => setLocationCode(event.target.value)}>
                    <option value="" disabled>Choose a country</option>
                    {locations.map(({ code, label }) => <option key={code} value={code}>{label}</option>)}
                  </select>
                </Field>
              ) : (
                <Field label="Location code" className="w-full" help="The number your search data account gives the country.">
                  <input required type="number" min={1} step={1} value={locationCode} onChange={event => setLocationCode(event.target.value)} />
                </Field>
              )}
              <Field label="Language" className="w-full">
                <select value={languageCode} onChange={event => setLanguageCode(event.target.value)}>
                  {languageChoices(languageCode).map(({ code, label }) => <option key={code} value={code}>{label}</option>)}
                </select>
              </Field>
            </div>
            <div className="space-y-1">
              <p className="text-copy-15-strong text-primary">Your rankings</p>
              <p className="text-copy-14 text-secondary">The searches this site shows up for on Google, with the position, the page and how many people search.</p>
            </div>
            {source.reports.includes(RIVALS) && (
              <div>
                <Tick label="Also find search competitors" checked={withRivals} onChange={setWithRivals} />
                <p className="pl-[30px] text-copy-14 text-secondary">Sites that rank for the same searches.</p>
              </div>
            )}
            {error && <p role="alert" className="text-copy-14 text-negative">{error}</p>}
          </div>
          <footer className="flex items-center gap-3 border-t border-(--line-row) pt-4">
            <Button type="submit" size="lg" disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Continue'}</Button>
            <Button type="button" size="lg" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          </footer>
        </form>
      </SheetContent>
    </Sheet>
  )
}
