import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { useRouter } from '@tanstack/react-router'
import { useQueryClient } from '@tanstack/react-query'
import {
  describeError,
  formatLocaleLabel,
  normalizeProjectDomain,
  ownedUrlPrefixesSchema,
  type ProjectPatchRequest,
  type ResultsExportFormat,
} from '@canonry/canonry-contracts'
import { patchApiV1ProjectsByName } from '@canonry/canonry-api-client'
import {
  getApiV1ProjectsByNameQueryKey,
  getApiV1ProjectsQueryKey,
} from '@canonry/canonry-api-client/react-query'

import {
  addLocation,
  deleteProject,
  downloadResultsExport,
  heyClient,
  invokeWeb,
  isEmbed,
  isPublicDemo,
  removeLocation,
  setDefaultLocation,
  type ApiLocation,
  type ApiProject,
  type ProjectSettingsPatch,
} from '../../api.js'
import { useAccount } from '../../contexts/account-context.js'
import { LAUNCHPAD_COUNTRIES, LAUNCHPAD_LANGUAGES } from '../../pages/OnboardingSetupPage.js'
import { asyncHandler } from '../../lib/async-handler.js'
import { sameSites, scanSiteChoices, toggleSite } from '../../lib/site-audit-sites.js'
import { addToast } from '../../lib/toast-store.js'
import { Field, Fields, Saves, SettingRow, SettingSection, Tick, Ticks } from '../shared/SettingRows.js'

const COMMON_TIMEZONES = [
  'UTC',
  'America/New_York',
  'America/Chicago',
  'America/Denver',
  'America/Phoenix',
  'America/Los_Angeles',
  'America/Toronto',
  'America/Sao_Paulo',
  'Europe/London',
  'Europe/Paris',
  'Europe/Berlin',
  'Europe/Athens',
  'Asia/Dubai',
  'Asia/Singapore',
  'Asia/Tokyo',
  'Australia/Sydney',
] as const

const OUTLINE_BUTTON_CLASS =
  'inline-flex h-10 items-center justify-center gap-2 whitespace-nowrap rounded-lg border border-(--line-control) bg-transparent px-4 text-copy-15-strong text-primary transition-colors hover:bg-(--picked) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you) disabled:pointer-events-none disabled:opacity-50'

export interface ProjectSettingsProject {
  name: string
  configRevision: number
  displayName: string
  canonicalDomain: string
  ownedDomains: string[]
  ownedUrlPrefixes?: string[]
  siteAuditDomains?: string[]
  aliases: string[]
  country: string
  language: string
  tags?: string[]
  locations: Array<{ label: string; city: string; region: string; country: string; timezone?: string }>
  defaultLocation: string | null
}

function summarizeList(items: readonly string[]): { value?: string; quiet?: string } {
  if (items.length === 0) return { quiet: 'None' }
  if (items.length <= 3) return { value: items.join(', ') }
  return { value: `${items.slice(0, 3).join(', ')} and ${items.length - 3} more` }
}

function hasPathAfterHost(raw: string): boolean {
  const trimmed = raw.trim()
  if (!trimmed) return false
  const withoutScheme = trimmed.replace(/^https?:\/\//i, '')
  const withoutTrailing = withoutScheme.replace(/\/+$/, '')
  return withoutTrailing.includes('/')
}

function parseOwnedLines(rawText: string): {
  domains: string[]
  prefixes: string[]
  error?: string
} {
  const lines = rawText.split('\n').map(line => line.trim()).filter(Boolean)
  const bareCandidates: string[] = []
  const prefixCandidates: string[] = []

  for (const line of lines) {
    if (hasPathAfterHost(line)) prefixCandidates.push(line)
    else bareCandidates.push(line)
  }

  let prefixes: string[] = []
  if (prefixCandidates.length > 0) {
    const parsed = ownedUrlPrefixesSchema.safeParse(prefixCandidates)
    if (!parsed.success) {
      return {
        domains: [],
        prefixes: [],
        error: parsed.error.issues[0]?.message ?? 'Enter a valid host or host and path.',
      }
    }
    prefixes = parsed.data
  }

  const domains: string[] = []
  const seen = new Set<string>()
  for (const rawHost of bareCandidates) {
    const normalized = normalizeProjectDomain(rawHost)
    if (!normalized || /\s/.test(normalized) || normalized.includes('/')) {
      return {
        domains: [],
        prefixes: [],
        error: `Enter a valid host name for "${rawHost}".`,
      }
    }
    const key = normalized.toLowerCase()
    if (!seen.has(key)) {
      seen.add(key)
      domains.push(normalized)
    }
  }

  return { domains, prefixes }
}

function parseAliasLines(rawText: string): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const line of rawText.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    const key = trimmed.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    result.push(trimmed)
  }
  return result
}

function sameStringList(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((item, idx) => item === right[idx])
}

type RemovedLocationEntry = {
  location: ProjectSettingsProject['locations'][number]
  wasDefault: boolean
}

export function ProjectSettingsSection({
  project,
  onUpdateProject,
  onDeleteProject,
  hasPageTitle: _hasPageTitle = false,
  openRowId,
  onOpenRowChange,
}: {
  hasPageTitle?: boolean
  project: ProjectSettingsProject
  onUpdateProject: (projectName: string, updates: ProjectSettingsPatch) => Promise<void>
  onDeleteProject?: () => Promise<void>
  openRowId?: string | null
  onOpenRowChange?: (rowId: string | null) => void
}) {
  const { canWrite } = useAccount()
  const embed = isEmbed()
  const demo = isPublicDemo()
  const canChange = canWrite && !embed && !demo

  const router = useRouter({ warn: false }) as { navigate?: (opts: { to: string }) => Promise<void> } | null
  const queryClient = useQueryClient()

  const [localOpen, setLocalOpen] = useState<string | null>(null)
  const currentOpen = openRowId !== undefined ? openRowId : localOpen

  // Capture base configRevision when a row opens so background refetches never
  // advance expectedConfigRevision mid-edit.
  const [editBase, setEditBase] = useState<ProjectSettingsProject | null>(null)
  const base = editBase ?? project

  const [displayName, setDisplayName] = useState(project.displayName)
  const [canonicalDomain, setCanonicalDomain] = useState(project.canonicalDomain)
  const [ownedDraft, setOwnedDraft] = useState('')
  const [ownedError, setOwnedError] = useState<string | undefined>(undefined)
  const [auditDomains, setAuditDomains] = useState<string[]>(project.siteAuditDomains ?? [])
  const [aliasDraft, setAliasDraft] = useState('')
  const [country, setCountry] = useState(project.country)
  const [language, setLanguage] = useState(project.language)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)

  // Places management + Undo
  const [locationError, setLocationError] = useState<string | null>(null)
  const [locationWorking, setLocationWorking] = useState(false)
  const [removedLocations, setRemovedLocations] = useState<RemovedLocationEntry[]>([])
  const [newLocLabel, setNewLocLabel] = useState('')
  const [newLocCity, setNewLocCity] = useState('')
  const [newLocRegion, setNewLocRegion] = useState('')
  const [newLocCountry, setNewLocCountry] = useState(project.country || 'US')
  const [newLocTimezone, setNewLocTimezone] = useState('America/New_York')

  // Export & Delete
  const [exportingFormat, setExportingFormat] = useState<ResultsExportFormat | null>(null)
  const [resultsExportError, setResultsExportError] = useState<string | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)

  const fieldId = useId()
  const ownedTextareaRef = useRef<HTMLTextAreaElement>(null)
  const buttonRefs = useRef<Record<string, HTMLButtonElement | null>>({})

  const combinedSavedOwned = useMemo(
    () => [...(project.ownedDomains ?? []), ...(project.ownedUrlPrefixes ?? [])].join('\n'),
    [project.ownedDomains, project.ownedUrlPrefixes],
  )

  const syncFromProject = (source: ProjectSettingsProject) => {
    setDisplayName(source.displayName)
    setCanonicalDomain(source.canonicalDomain)
    setOwnedDraft([...(source.ownedDomains ?? []), ...(source.ownedUrlPrefixes ?? [])].join('\n'))
    setAuditDomains(source.siteAuditDomains ?? [])
    setAliasDraft((source.aliases ?? []).join('\n'))
    setCountry(source.country)
    setLanguage(source.language)
    setNewLocCountry(source.country || 'US')
    setSaveError(null)
    setOwnedError(undefined)
  }

  useEffect(() => {
    if (!currentOpen || !editBase) {
      syncFromProject(project)
    }
  }, [project, currentOpen, editBase])

  const setRowOpen = (rowId: string, nextOpen: boolean, restoreFocus = false) => {
    const next = nextOpen ? rowId : null
    if (nextOpen) {
      setEditBase(project)
      syncFromProject(project)
      setLocationError(null)
      setDeleteError(null)
      setRemovedLocations([])
    } else {
      setEditBase(null)
      syncFromProject(project)
      setLocationError(null)
      setDeleteError(null)
      setRemovedLocations([])
      if (restoreFocus) {
        queueMicrotask(() => buttonRefs.current[rowId]?.focus())
      }
    }
    if (openRowId === undefined) setLocalOpen(next)
    onOpenRowChange?.(next)
  }

  async function commitPatch(
    rowId: string,
    patch: Omit<ProjectSettingsPatch, 'expectedConfigRevision'>,
    detail: string,
  ) {
    if (!canChange || saving) return
    const revision = editBase?.configRevision ?? project.configRevision
    setSaving(true)
    setSaveError(null)
    try {
      await onUpdateProject(project.name, {
        ...patch,
        expectedConfigRevision: revision,
      })
      setRowOpen(rowId, false, true)
      addToast({
        title: 'Saved',
        detail,
        tone: 'positive',
        dedupeKey: `project:update:${project.name}`,
        dedupeMode: 'replace',
      })
    } catch (err) {
      setSaveError(describeError(err))
    } finally {
      setSaving(false)
    }
  }

  async function handleSaveOwned() {
    if (!canChange || saving) return
    const parsed = parseOwnedLines(ownedDraft)
    if (parsed.error) {
      setOwnedError(parsed.error)
      ownedTextareaRef.current?.focus()
      return
    }
    setOwnedError(undefined)

    const allowedScanSites = new Set(
      scanSiteChoices({ canonicalDomain: base.canonicalDomain, ownedDomains: parsed.domains }).owned,
    )
    const nextAuditDomains = auditDomains.filter(site => allowedScanSites.has(site))
    const prevDomains = base.ownedDomains ?? []
    const prevPrefixes = base.ownedUrlPrefixes ?? []
    const prevAuditDomains = base.siteAuditDomains ?? []

    const settingsPatch: Omit<ProjectSettingsPatch, 'expectedConfigRevision'> = {}
    if (!sameStringList(parsed.domains, prevDomains)) settingsPatch.ownedDomains = parsed.domains
    if (!sameStringList(parsed.prefixes, prevPrefixes)) settingsPatch.ownedUrlPrefixes = parsed.prefixes
    const siteAuditChanged = !sameSites(nextAuditDomains, prevAuditDomains)

    if (Object.keys(settingsPatch).length === 0 && !siteAuditChanged) {
      setRowOpen('p-owned', false, true)
      return
    }

    if (!siteAuditChanged) {
      await commitPatch('p-owned', settingsPatch, 'Other sites you own updated.')
      return
    }

    const revision = editBase?.configRevision ?? project.configRevision
    const body: ProjectPatchRequest = {
      ...settingsPatch,
      siteAuditDomains: nextAuditDomains,
      expectedConfigRevision: revision,
    }
    setSaving(true)
    setSaveError(null)
    try {
      const updated = await invokeWeb<ApiProject>(() =>
        patchApiV1ProjectsByName({ client: heyClient, path: { name: project.name }, body }),
      )
      queryClient.setQueryData(
        getApiV1ProjectsByNameQueryKey({ client: heyClient, path: { name: project.name } }),
        updated,
      )
      queryClient.setQueryData<ApiProject[]>(
        getApiV1ProjectsQueryKey({ client: heyClient }),
        items => items?.map(item => (item.name === updated.name ? updated : item)),
      )
      setRowOpen('p-owned', false, true)
      addToast({
        title: 'Saved',
        detail: 'Other sites you own updated.',
        tone: 'positive',
        dedupeKey: `project:update:${project.name}`,
        dedupeMode: 'replace',
      })
    } catch (err) {
      setSaveError(describeError(err))
    } finally {
      setSaving(false)
    }
  }

  async function handleAddLocation() {
    if (!canChange || locationWorking) return
    const label = newLocLabel.trim()
    const city = newLocCity.trim()
    const region = newLocRegion.trim()
    const locCountry = newLocCountry.trim().toUpperCase()
    if (!label || !city || !region || !locCountry) return
    setLocationWorking(true)
    setLocationError(null)
    try {
      const loc: ApiLocation = { label, city, region, country: locCountry }
      if (newLocTimezone.trim()) loc.timezone = newLocTimezone.trim()
      await addLocation(project.name, loc)
      setNewLocLabel('')
      setNewLocCity('')
      setNewLocRegion('')
      addToast({
        title: 'Place added',
        detail: `${label} is now available for ${project.displayName || project.name}.`,
        tone: 'positive',
        dedupeKey: `project:location:add:${project.name}:${label}`,
        dedupeMode: 'drop',
      })
    } catch (err) {
      setLocationError(describeError(err))
    } finally {
      setLocationWorking(false)
    }
  }

  async function handleRemoveLocation(loc: ProjectSettingsProject['locations'][number]) {
    if (!canChange || locationWorking) return
    const wasDefault = loc.label === project.defaultLocation
    setLocationWorking(true)
    setLocationError(null)
    try {
      await removeLocation(project.name, loc.label)
      setRemovedLocations(current => [
        ...current.filter(item => item.location.label !== loc.label),
        { location: loc, wasDefault },
      ])
    } catch (err) {
      setLocationError(describeError(err))
    } finally {
      setLocationWorking(false)
    }
  }

  async function handleUndoRemoveLocation(entry: RemovedLocationEntry) {
    if (!canChange || locationWorking) return
    setLocationWorking(true)
    setLocationError(null)
    try {
      await addLocation(project.name, entry.location)
      if (entry.wasDefault) {
        await setDefaultLocation(project.name, entry.location.label)
      }
      setRemovedLocations(current => current.filter(item => item.location.label !== entry.location.label))
    } catch (err) {
      setLocationError(describeError(err))
    } finally {
      setLocationWorking(false)
    }
  }

  async function handleSetDefaultLocation(label: string) {
    if (!canChange || locationWorking) return
    setLocationWorking(true)
    setLocationError(null)
    try {
      await setDefaultLocation(project.name, label)
      addToast({
        title: 'Default place updated',
        detail: `${label} is now the default for ${project.displayName || project.name}.`,
        tone: 'positive',
        dedupeKey: `project:location:default:${project.name}`,
        dedupeMode: 'replace',
      })
    } catch (err) {
      setLocationError(describeError(err))
    } finally {
      setLocationWorking(false)
    }
  }

  async function handleResultsExport(format: ResultsExportFormat) {
    setExportingFormat(format)
    setResultsExportError(null)
    try {
      await downloadResultsExport(project.name, format)
      addToast({
        title: `${format.toUpperCase()} download started`,
        detail: `Saved answers for ${project.displayName || project.name}.`,
        tone: 'positive',
        dedupeKey: `project:results-export:${project.name}`,
        dedupeMode: 'replace',
      })
    } catch (err) {
      setResultsExportError(describeError(err))
    } finally {
      setExportingFormat(null)
    }
  }

  async function handleDelete() {
    if (!canChange || deleting) return
    setDeleting(true)
    setDeleteError(null)
    try {
      if (onDeleteProject) {
        await onDeleteProject()
      } else {
        await deleteProject(project.name)
        addToast({
          title: 'Project deleted',
          detail: `${project.displayName || project.name} was removed.`,
          tone: 'positive',
          dedupeKey: `project:delete:${project.name}`,
          dedupeMode: 'drop',
        })
        if (router?.navigate) await router.navigate({ to: '/' })
      }
    } catch (err) {
      setDeleteError(describeError(err))
    } finally {
      setDeleting(false)
    }
  }

  const ownedSummary = summarizeList([...(project.ownedDomains ?? []), ...(project.ownedUrlPrefixes ?? [])])
  const aliasSummary = summarizeList(project.aliases ?? [])
  const placesSummary = project.locations.length > 0
    ? summarizeList(project.locations.map(loc => loc.label))
    : { quiet: 'Not tied to a place' }

  const draftOwnedBare = useMemo(() => {
    const bare: string[] = []
    for (const raw of ownedDraft.split('\n')) {
      const trimmed = raw.trim()
      if (!trimmed || hasPathAfterHost(trimmed)) continue
      const normalized = normalizeProjectDomain(trimmed)
      if (normalized) bare.push(normalized)
    }
    return bare
  }, [ownedDraft])
  const draftScanSites = useMemo(
    () => scanSiteChoices({ canonicalDomain: base.canonicalDomain, ownedDomains: draftOwnedBare }),
    [base.canonicalDomain, draftOwnedBare],
  )

  const countryOptions = useMemo(() => {
    const normalized = country.trim().toUpperCase()
    const hasCurrent = LAUNCHPAD_COUNTRIES.some(opt => opt.value === normalized)
    if (!normalized || hasCurrent) return LAUNCHPAD_COUNTRIES
    return [{ value: normalized, label: normalized }, ...LAUNCHPAD_COUNTRIES]
  }, [country])

  const languageOptions = useMemo(() => {
    const normalized = language.trim().toLowerCase()
    const hasCurrent = LAUNCHPAD_LANGUAGES.some(opt => opt.value === normalized)
    if (!normalized || hasCurrent) return LAUNCHPAD_LANGUAGES
    return [{ value: normalized, label: normalized }, ...LAUNCHPAD_LANGUAGES]
  }, [language])

  const newLocValid = Boolean(newLocLabel.trim() && newLocCity.trim() && newLocRegion.trim() && newLocCountry.trim())
  const activeLabels = new Set(project.locations.map(loc => loc.label))
  const visibleRemovedLocations = removedLocations.filter(entry => !activeLabels.has(entry.location.label))

  return (
    <SettingSection id="project-details">
      <SettingRow
        id="p-name"
        name="Name"
        value={project.displayName || project.name}
        open={currentOpen === 'p-name'}
        onToggle={next => setRowOpen('p-name', next)}
        buttonRef={el => { buttonRefs.current['p-name'] = el }}
      >
        <Fields>
          <Field label="Name" htmlFor={`${fieldId}-name`}>
            <input
              id={`${fieldId}-name`}
              type="text"
              readOnly={!canChange}
              disabled={saving}
              value={displayName}
              placeholder="My Project"
              onChange={event => {
                setDisplayName(event.target.value)
                setSaveError(null)
              }}
            />
          </Field>
        </Fields>
        {canChange ? (
          <Saves
            saving={saving}
            disabled={!displayName.trim() || displayName.trim() === base.displayName}
            onSave={() => void commitPatch('p-name', { displayName: displayName.trim() }, 'Name updated.')}
            onCancel={() => setRowOpen('p-name', false, true)}
            status={saveError}
            statusTone="negative"
          />
        ) : null}
      </SettingRow>

      <SettingRow
        id="p-site"
        name="Website"
        value={project.canonicalDomain}
        open={currentOpen === 'p-site'}
        onToggle={next => setRowOpen('p-site', next)}
        buttonRef={el => { buttonRefs.current['p-site'] = el }}
      >
        <Fields>
          <Field label="Website" htmlFor={`${fieldId}-site`}>
            <input
              id={`${fieldId}-site`}
              type="text"
              readOnly={!canChange}
              disabled={saving}
              value={canonicalDomain}
              placeholder="example.com"
              onChange={event => {
                setCanonicalDomain(event.target.value)
                setSaveError(null)
              }}
            />
          </Field>
        </Fields>
        {canChange ? (
          <Saves
            saving={saving}
            disabled={!canonicalDomain.trim() || canonicalDomain.trim() === base.canonicalDomain}
            onSave={() => void commitPatch('p-site', { canonicalDomain: canonicalDomain.trim() }, 'Website updated.')}
            onCancel={() => setRowOpen('p-site', false, true)}
            status={saveError}
            statusTone="negative"
          />
        ) : null}
      </SettingRow>

      <SettingRow
        id="p-owned"
        name="Other sites you own"
        value={ownedSummary.value}
        quiet={ownedSummary.quiet}
        open={currentOpen === 'p-owned'}
        onToggle={next => setRowOpen('p-owned', next)}
        buttonRef={el => { buttonRefs.current['p-owned'] = el }}
      >
        <Fields>
          <Field
            label="Sites or pages"
            wide
            htmlFor={`${fieldId}-owned`}
            hint="One on each line"
            help="A link to one of these counts as a link to you"
            error={ownedError}
          >
            <textarea
              ref={ownedTextareaRef}
              id={`${fieldId}-owned`}
              rows={3}
              spellCheck={false}
              readOnly={!canChange}
              disabled={saving}
              aria-invalid={ownedError ? true : undefined}
              placeholder="docs.example.com"
              value={ownedDraft}
              onChange={event => {
                setOwnedDraft(event.target.value)
                setOwnedError(undefined)
                setSaveError(null)
              }}
            />
          </Field>
        </Fields>

        {draftScanSites.owned.length > 0 ? (
          <div className="grid gap-2">
            <h3 className="text-copy-15-strong text-primary">Read them in a scan too</h3>
            <Ticks label="Owned sites included in Agent Readiness audit scans">
              {draftScanSites.owned.map(site => (
                <Tick
                  key={site}
                  label={site}
                  checked={auditDomains.includes(site)}
                  disabled={!canChange || saving}
                  onChange={checked => setAuditDomains(current => toggleSite(draftScanSites.owned, current, site, checked))}
                />
              ))}
            </Ticks>
          </div>
        ) : null}

        {canChange ? (
          <Saves
            saving={saving}
            disabled={
              ownedDraft === combinedSavedOwned
              && sameSites(
                auditDomains.filter(site => draftScanSites.owned.includes(site)),
                base.siteAuditDomains ?? [],
              )
            }
            onSave={() => void handleSaveOwned()}
            onCancel={() => setRowOpen('p-owned', false, true)}
            status={saveError}
            statusTone="negative"
          />
        ) : null}
      </SettingRow>

      <SettingRow
        id="p-alias"
        name="Other names"
        value={aliasSummary.value}
        quiet={aliasSummary.quiet}
        open={currentOpen === 'p-alias'}
        onToggle={next => setRowOpen('p-alias', next)}
        buttonRef={el => { buttonRefs.current['p-alias'] = el }}
      >
        <Fields>
          <Field
            label="Names"
            wide
            htmlFor={`${fieldId}-aliases`}
            hint="One on each line"
            help="An answer that says one of these counts as naming you"
          >
            <textarea
              id={`${fieldId}-aliases`}
              rows={3}
              readOnly={!canChange}
              disabled={saving}
              value={aliasDraft}
              onChange={event => {
                setAliasDraft(event.target.value)
                setSaveError(null)
              }}
            />
          </Field>
        </Fields>
        {canChange ? (
          <Saves
            saving={saving}
            disabled={sameStringList(parseAliasLines(aliasDraft), base.aliases ?? [])}
            onSave={() => void commitPatch('p-alias', { aliases: parseAliasLines(aliasDraft) }, 'Other names updated.')}
            onCancel={() => setRowOpen('p-alias', false, true)}
            status={saveError}
            statusTone="negative"
          />
        ) : null}
      </SettingRow>

      <SettingRow
        id="p-market"
        name="Market"
        value={formatLocaleLabel(project.country, project.language)}
        open={currentOpen === 'p-market'}
        onToggle={next => setRowOpen('p-market', next)}
        buttonRef={el => { buttonRefs.current['p-market'] = el }}
      >
        <Fields>
          <Field label="Country" htmlFor={`${fieldId}-country`}>
            <select
              id={`${fieldId}-country`}
              disabled={!canChange || saving}
              value={country.toUpperCase()}
              onChange={event => {
                setCountry(event.target.value)
                setSaveError(null)
              }}
            >
              {countryOptions.map(opt => (
                <option key={opt.value} value={opt.value}>{opt.label}</option>
              ))}
            </select>
          </Field>
          <Field label="Language" htmlFor={`${fieldId}-language`}>
            <select
              id={`${fieldId}-language`}
              disabled={!canChange || saving}
              value={language.toLowerCase()}
              onChange={event => {
                setLanguage(event.target.value)
                setSaveError(null)
              }}
            >
              {languageOptions.map(opt => (
                <option key={opt.value} value={opt.value}>{opt.label}</option>
              ))}
            </select>
          </Field>
        </Fields>
        {canChange ? (
          <Saves
            saving={saving}
            disabled={
              country.trim().toUpperCase() === base.country.toUpperCase()
              && language.trim().toLowerCase() === base.language.toLowerCase()
            }
            onSave={() =>
              void commitPatch(
                'p-market',
                {
                  ...(country.trim().toUpperCase() !== base.country.toUpperCase() ? { country: country.trim().toUpperCase() } : {}),
                  ...(language.trim().toLowerCase() !== base.language.toLowerCase() ? { language: language.trim().toLowerCase() } : {}),
                },
                'Market updated.',
              )
            }
            onCancel={() => setRowOpen('p-market', false, true)}
            status={saveError}
            statusTone="negative"
          />
        ) : null}
      </SettingRow>

      {!embed ? (
        <SettingRow
          id="p-places"
          name="Places"
          value={placesSummary.value}
          quiet={placesSummary.quiet}
          open={currentOpen === 'p-places'}
          onToggle={next => setRowOpen('p-places', next)}
          buttonRef={el => { buttonRefs.current['p-places'] = el }}
        >
          <p>AI engines answer as if asked from each place. A query without its own place uses the default.</p>

          {locationError ? (
            <p role="alert" className="text-copy-14 text-negative">{locationError}</p>
          ) : null}

          {project.locations.length > 0 || visibleRemovedLocations.length > 0 ? (
            <ul className="border-t border-(--line-row)">
              {project.locations.map(loc => {
                const isDefault = loc.label === project.defaultLocation
                return (
                  <li
                    key={loc.label}
                    className="flex min-h-12 flex-wrap items-center justify-between gap-4 border-b border-(--line-row) py-2.5"
                  >
                    <div className="min-w-0 flex-1">
                      <span className="text-copy-15-strong text-primary">{loc.label}</span>
                      <span className="ml-3 text-copy-14 text-secondary">
                        {[loc.city, loc.region, loc.country, loc.timezone].filter(Boolean).join(', ')}
                      </span>
                    </div>
                    <div className="flex items-center gap-4">
                      {isDefault ? (
                        <span className="text-copy-14 text-secondary">Default</span>
                      ) : canChange ? (
                        <button
                          type="button"
                          disabled={locationWorking}
                          onClick={asyncHandler(() => handleSetDefaultLocation(loc.label))}
                          className="text-copy-15-strong text-link hover:underline disabled:opacity-50"
                        >
                          Make default
                        </button>
                      ) : null}
                      {canChange ? (
                        <button
                          type="button"
                          disabled={locationWorking}
                          onClick={asyncHandler(() => handleRemoveLocation(loc))}
                          aria-label={`Remove ${loc.label}`}
                          className="text-copy-15-strong text-link hover:underline disabled:opacity-50"
                        >
                          Remove
                        </button>
                      ) : null}
                    </div>
                  </li>
                )
              })}

              {visibleRemovedLocations.map(entry => (
                <li
                  key={`removed-${entry.location.label}`}
                  className="flex min-h-12 flex-wrap items-center justify-between gap-4 border-b border-(--line-row) py-2.5"
                >
                  <div className="min-w-0 flex-1">
                    <span className="text-copy-15 text-secondary">{entry.location.label}</span>
                    <span className="ml-3 text-copy-14 text-secondary">Removed</span>
                  </div>
                  {canChange ? (
                    <button
                      type="button"
                      disabled={locationWorking}
                      onClick={asyncHandler(() => handleUndoRemoveLocation(entry))}
                      className="text-copy-15-strong text-link hover:underline disabled:opacity-50"
                    >
                      Undo
                    </button>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : null}

          {canChange ? (
            <>
              <h3 className="text-copy-15-strong text-primary">Add a place</h3>
              <Fields>
                <Field label="Name" third htmlFor={`${fieldId}-loc-name`} hint="Miami">
                  <input
                    id={`${fieldId}-loc-name`}
                    type="text"
                    disabled={locationWorking}
                    placeholder="Miami"
                    value={newLocLabel}
                    onChange={event => setNewLocLabel(event.target.value)}
                  />
                </Field>
                <Field label="City" third htmlFor={`${fieldId}-loc-city`} hint="Miami">
                  <input
                    id={`${fieldId}-loc-city`}
                    type="text"
                    disabled={locationWorking}
                    placeholder="Miami"
                    value={newLocCity}
                    onChange={event => setNewLocCity(event.target.value)}
                  />
                </Field>
                <Field label="State or region" third htmlFor={`${fieldId}-loc-region`} hint="Florida">
                  <input
                    id={`${fieldId}-loc-region`}
                    type="text"
                    disabled={locationWorking}
                    placeholder="Florida"
                    value={newLocRegion}
                    onChange={event => setNewLocRegion(event.target.value)}
                  />
                </Field>
                <Field label="Country" third htmlFor={`${fieldId}-loc-country`}>
                  <select
                    id={`${fieldId}-loc-country`}
                    disabled={locationWorking}
                    value={newLocCountry.toUpperCase()}
                    onChange={event => setNewLocCountry(event.target.value)}
                  >
                    {LAUNCHPAD_COUNTRIES.map(opt => (
                      <option key={opt.value} value={opt.value}>{opt.label}</option>
                    ))}
                  </select>
                </Field>
                <Field label="Time zone" third htmlFor={`${fieldId}-loc-tz`}>
                  <select
                    id={`${fieldId}-loc-tz`}
                    disabled={locationWorking}
                    value={newLocTimezone}
                    onChange={event => setNewLocTimezone(event.target.value)}
                  >
                    <option value="">None</option>
                    {COMMON_TIMEZONES.map(tz => (
                      <option key={tz} value={tz}>{tz}</option>
                    ))}
                  </select>
                </Field>
              </Fields>
              <Saves
                primaryLabel={locationWorking ? 'Adding…' : 'Add'}
                disabled={!newLocValid}
                saving={locationWorking}
                onSave={() => void handleAddLocation()}
                cancel={false}
              />
            </>
          ) : null}
        </SettingRow>
      ) : null}

      <SettingRow
        id="p-file"
        name="Download answers"
        quiet="Every saved answer"
        open={currentOpen === 'p-file'}
        onToggle={next => setRowOpen('p-file', next)}
        buttonRef={el => { buttonRefs.current['p-file'] = el }}
      >
        <p>One line for each query and AI engine.</p>
        <div className="flex flex-wrap items-center gap-3">
          {(['csv', 'json'] as const).map(format => (
            <button
              key={format}
              type="button"
              disabled={exportingFormat !== null}
              onClick={asyncHandler(() => handleResultsExport(format))}
              className={OUTLINE_BUTTON_CLASS}
            >
              {exportingFormat === format ? `Preparing ${format.toUpperCase()}…` : format.toUpperCase()}
            </button>
          ))}
        </div>
        {resultsExportError ? (
          <p role="alert" className="text-copy-14 text-negative">{resultsExportError}</p>
        ) : null}
      </SettingRow>

      {canChange ? (
        <SettingRow
          id="p-gone"
          name="Delete project"
          open={currentOpen === 'p-gone'}
          onToggle={next => setRowOpen('p-gone', next)}
          buttonRef={el => { buttonRefs.current['p-gone'] = el }}
        >
          <p>
            Deletes {project.displayName || project.name} with all its queries, checks and reports. This can’t be undone.
          </p>
          <Saves
            destructive
            primaryLabel={deleting ? 'Deleting…' : 'Delete project'}
            saving={deleting}
            onSave={() => void handleDelete()}
            cancelLabel="Keep it"
            onCancel={() => setRowOpen('p-gone', false, true)}
            status={deleteError}
            statusTone="negative"
          />
        </SettingRow>
      ) : null}
    </SettingSection>
  )
}
