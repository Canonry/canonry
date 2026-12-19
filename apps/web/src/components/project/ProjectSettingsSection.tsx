import { useEffect, useId, useRef, useState } from 'react'
import { describeError, formatLocaleLabel, ownedUrlPrefixesSchema, PROJECT_OWNED_URL_PREFIX_LIMIT, type ResultsExportFormat } from '@canonry/canonry-contracts'

import { Button } from '../ui/button.js'
import { InfoTooltip } from '../shared/InfoTooltip.js'
import { addLocation, downloadResultsExport, removeLocation, setDefaultLocation, isEmbed, isPublicDemo, type ApiLocation, type ProjectSettingsPatch } from '../../api.js'
import { addToast } from '../../lib/toast-store.js'
import { asyncHandler } from '../../lib/async-handler.js'

export function ProjectSettingsSection({
  project,
  onUpdateProject,
  hasPageTitle = false,
}: {
  hasPageTitle?: boolean
  project: { name: string; configRevision: number; displayName: string; canonicalDomain: string; ownedDomains: string[]; ownedUrlPrefixes?: string[]; aliases: string[]; country: string; language: string; tags?: string[]; locations: Array<{ label: string; city: string; region: string; country: string; timezone?: string }>; defaultLocation: string | null }
  onUpdateProject: (projectName: string, updates: ProjectSettingsPatch) => Promise<void>
}) {
  // A background refresh must never advance the revision of an open draft.
  const [editBase, setEditBase] = useState<typeof project | null>(null)
  const editing = editBase !== null
  const editButton = useRef<HTMLButtonElement>(null)
  const wasEditing = useRef(false)
  const base = editBase ?? project
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [displayName, setDisplayName] = useState(project.displayName)
  const [canonicalDomain, setCanonicalDomain] = useState(project.canonicalDomain)
  const [country, setCountry] = useState(project.country)
  const [language, setLanguage] = useState(project.language)
  const [ownedDomains, setOwnedDomains] = useState<string[]>(project.ownedDomains ?? [])
  const [newDomain, setNewDomain] = useState('')
  const [prefixDraft, setPrefixDraft] = useState<string>()
  const prefixField = useRef<HTMLTextAreaElement>(null)
  const [prefixError, setPrefixError] = useState<string>()
  const savedPrefixes = (base.ownedUrlPrefixes ?? []).join('\n')
  const prefixesChanged = prefixDraft !== undefined && prefixDraft !== savedPrefixes
  const [aliases, setAliases] = useState<string[]>(project.aliases ?? [])
  const [newAlias, setNewAlias] = useState('')

  // Location management state
  const [locationError, setLocationError] = useState<string | null>(null)
  const [locationWorking, setLocationWorking] = useState(false)
  const [showAddLocation, setShowAddLocation] = useState(false)
  const [newLocLabel, setNewLocLabel] = useState('')
  const [newLocCity, setNewLocCity] = useState('')
  const [newLocRegion, setNewLocRegion] = useState('')
  const [newLocCountry, setNewLocCountry] = useState('')
  const [newLocTimezone, setNewLocTimezone] = useState('')
  const [exportingFormat, setExportingFormat] = useState<ResultsExportFormat | null>(null)
  const [resultsExportError, setResultsExportError] = useState<string | null>(null)
  const fieldId = useId()

  useEffect(() => {
    if (wasEditing.current && !editing) editButton.current?.focus()
    wasEditing.current = editing
  }, [editing])

  // Sync local state when project prop changes (e.g. after save)
  useEffect(() => {
    if (!editing) {
      setDisplayName(project.displayName)
      setCanonicalDomain(project.canonicalDomain)
      setCountry(project.country)
      setLanguage(project.language)
      setOwnedDomains(project.ownedDomains ?? [])
      setAliases(project.aliases ?? [])
    }
  }, [project, editing])

  function handleCancel() {
    setEditBase(null)
    setError(null)
    setPrefixError(undefined)
    setDisplayName(project.displayName)
    setCanonicalDomain(project.canonicalDomain)
    setCountry(project.country)
    setLanguage(project.language)
    setOwnedDomains(project.ownedDomains ?? [])
    setAliases(project.aliases ?? [])
    setNewDomain('')
    setPrefixDraft(undefined)
    setNewAlias('')
  }

  function handleAddDomain() {
    const d = newDomain.trim()
    if (!d) return
    if (!ownedDomains.includes(d)) {
      setOwnedDomains([...ownedDomains, d])
    }
    setNewDomain('')
  }

  function handleRemoveDomain(domain: string) {
    setOwnedDomains(ownedDomains.filter(d => d !== domain))
  }

  function handleAddAlias() {
    const a = newAlias.trim()
    if (!a) return
    const key = a.toLowerCase()
    if (!aliases.some(existing => existing.toLowerCase() === key)) {
      setAliases([...aliases, a])
    }
    setNewAlias('')
  }

  function handleRemoveAlias(alias: string) {
    setAliases(aliases.filter(a => a !== alias))
  }

  const changes = {
    ...(displayName !== base.displayName ? { displayName: displayName.trim() } : {}),
    ...(canonicalDomain !== base.canonicalDomain ? { canonicalDomain: canonicalDomain.trim() } : {}),
    ...(country !== base.country ? { country: country.trim() } : {}),
    ...(language !== base.language ? { language: language.trim() } : {}),
    ...(JSON.stringify(ownedDomains) !== JSON.stringify(base.ownedDomains ?? []) ? { ownedDomains } : {}),
    ...(JSON.stringify(aliases) !== JSON.stringify(base.aliases ?? []) ? { aliases } : {}),
  }
  const hasChanges = prefixesChanged || Object.keys(changes).length > 0

  async function handleSave() {
    if (!editBase || !displayName.trim() || !canonicalDomain.trim() || !country.trim() || !language.trim()) return
    const prefixes = prefixesChanged
      ? ownedUrlPrefixesSchema.safeParse(prefixDraft.split('\n').map(line => line.trim()).filter(Boolean))
      : undefined
    if (prefixes && !prefixes.success) {
      setError(null)
      setPrefixError(prefixes.error.issues[0]?.message)
      prefixField.current?.focus()
      return
    }
    setSaving(true)
    setError(null)
    try {
      await onUpdateProject(project.name, {
        expectedConfigRevision: editBase.configRevision,
        ...changes,
        ...(prefixes ? { ownedUrlPrefixes: prefixes.data } : {}),
      })
      setEditBase(null)
      setPrefixDraft(undefined)
      addToast({
        title: 'Project settings saved',
        detail: `${displayName.trim()} was updated.`,
        tone: 'positive',
        dedupeKey: `project:update:${project.name}`,
        dedupeMode: 'replace',
      })
    } catch (err) {
      setError(describeError(err))
    } finally {
      setSaving(false)
    }
  }

  async function handleAddLocation() {
    const label = newLocLabel.trim()
    const city = newLocCity.trim()
    const region = newLocRegion.trim()
    const locCountry = newLocCountry.trim()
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
      setNewLocCountry('')
      setNewLocTimezone('')
      setShowAddLocation(false)
      addToast({
        title: 'Search location added',
        detail: `${label} is now available for ${project.name}.`,
        tone: 'positive',
        dedupeKey: `project:location:add:${project.name}:${label}`,
        dedupeMode: 'drop',
      })
    } catch (err) {
      setLocationError(err instanceof Error ? err.message : 'Failed to add search location')
    } finally {
      setLocationWorking(false)
    }
  }

  async function handleRemoveLocation(label: string) {
    setLocationWorking(true)
    setLocationError(null)
    try {
      await removeLocation(project.name, label)
      addToast({
        title: 'Search location removed',
        detail: `${label} was removed from ${project.name}.`,
        tone: 'positive',
        dedupeKey: `project:location:remove:${project.name}:${label}`,
        dedupeMode: 'drop',
      })
    } catch (err) {
      setLocationError(err instanceof Error ? err.message : 'Failed to remove search location')
    } finally {
      setLocationWorking(false)
    }
  }

  async function handleSetDefaultLocation(label: string) {
    setLocationWorking(true)
    setLocationError(null)
    try {
      await setDefaultLocation(project.name, label)
      addToast({
        title: 'Default search location updated',
        detail: `${label} is now the default for ${project.name}.`,
        tone: 'positive',
        dedupeKey: `project:location:default:${project.name}`,
        dedupeMode: 'replace',
      })
    } catch (err) {
      setLocationError(err instanceof Error ? err.message : 'Failed to set default search location')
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
        detail: `Historical citation and mention results for ${project.displayName}.`,
        tone: 'positive',
        dedupeKey: `project:results-export:${project.name}`,
        dedupeMode: 'replace',
      })
    } catch (err) {
      setResultsExportError(err instanceof Error ? err.message : 'Could not download tracking results.')
    } finally {
      setExportingFormat(null)
    }
  }

  // An embed and the public demo are view only: stored settings stay readable,
  // but nothing that would change them is offered.
  const canChange = !isEmbed() && !isPublicDemo()
  const inputClass = 'setup-input min-w-0 w-full h-9 pointer-coarse:min-h-11'
  const rowHeading = 'px-4 pt-2 text-left text-label-14 text-secondary @[520px]/details:w-48 @[520px]/details:py-2'
  const rowValue = 'px-4 pb-2 text-heading @[520px]/details:py-2'
  const labelClass = 'mb-1 block text-label-14-strong text-secondary'
  const newLocValid = newLocLabel.trim() && newLocCity.trim() && newLocRegion.trim() && newLocCountry.trim()

  return (
    <>
      <section id="project-details" tabIndex={-1} className="@container/details scroll-mt-24 focus-visible:outline-offset-4">
      <div className="section-head section-head-inline items-center">
        <div>
          <h2 className="text-heading-16 text-heading">{hasPageTitle ? 'Project details' : 'Project settings'}</h2>
        </div>
        {canChange && !editing && (
          <Button ref={editButton} type="button" variant="outline" size="sm" onClick={() => setEditBase(project)}>
            Edit settings
          </Button>
        )}
      </div>

      {canChange && editing ? (
        <div className="material-base space-y-4 p-4 [overflow-wrap:anywhere]">
          <div className="grid grid-cols-1 gap-4 @[520px]/details:grid-cols-2">
            <div>
              <label htmlFor={`${fieldId}-display-name`} className={labelClass}>Display name</label>
              <input id={`${fieldId}-display-name`} className={inputClass} type="text" value={displayName} onChange={(e) => setDisplayName(e.target.value)} placeholder="My Project" />
            </div>
            <div>
              <label htmlFor={`${fieldId}-main-domain`} className={labelClass}>Main domain</label>
              <input id={`${fieldId}-main-domain`} className={inputClass} type="text" value={canonicalDomain} onChange={(e) => setCanonicalDomain(e.target.value)} placeholder="example.com" />
            </div>
            <div>
              <label htmlFor={`${fieldId}-country`} className={labelClass}>Country</label>
              <input id={`${fieldId}-country`} className={inputClass} type="text" value={country} onChange={(e) => setCountry(e.target.value)} placeholder="US" maxLength={2} />
            </div>
            <div>
              <label htmlFor={`${fieldId}-language`} className={labelClass}>Language</label>
              <input id={`${fieldId}-language`} className={inputClass} type="text" value={language} onChange={(e) => setLanguage(e.target.value)} placeholder="en" />
            </div>
          </div>

          <div>
            <label htmlFor={`${fieldId}-owned-domain`} className={labelClass}>Owned domains</label>
            <div className="flex flex-wrap gap-1.5 mb-2">
              {ownedDomains.map((d) => (
                <span key={d} className="inline-flex min-w-0 max-w-full items-center gap-1 rounded-md border border-default bg-surface-inset px-2 py-1 text-label-13 text-neutral">
                  {d}
                  <button type="button" className="ml-0.5 text-muted hover:text-strong transition-colors" onClick={() => handleRemoveDomain(d)} aria-label={`Remove ${d}`}>×</button>
                </span>
              ))}
            </div>
            <div className="flex items-center gap-2">
              <input
                id={`${fieldId}-owned-domain`}
                className={`${inputClass} flex-1`}
                type="text"
                placeholder="docs.example.com"
                value={newDomain}
                onChange={(e) => setNewDomain(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), handleAddDomain())}
              />
              <Button type="button" variant="outline" size="sm" disabled={!newDomain.trim()} onClick={handleAddDomain}>
                Add
              </Button>
            </div>
          </div>

          <div>
            <div className="flex items-center gap-1">
              <label htmlFor={`${fieldId}-owned-urls`} className={labelClass}>Owned URL prefixes</label>
              <InfoTooltip text="New checks count citations to these paths and their subpages. Hosts and paths ignore case. Other pages on the same site do not count. Stored answers stay unchanged." />
            </div>
            <p id={`${fieldId}-owned-urls-help`} className="mb-1.5 text-copy-14 text-secondary">
              Enter one host and path per line, up to {PROJECT_OWNED_URL_PREFIX_LIMIT}.
            </p>
            <textarea
              ref={prefixField}
              id={`${fieldId}-owned-urls`}
              aria-invalid={prefixError ? true : undefined}
              aria-describedby={prefixError ? `${fieldId}-owned-urls-error` : `${fieldId}-owned-urls-help`}
              className="setup-textarea w-full"
              rows={3}
              spellCheck={false}
              placeholder="github.com/owner/repo"
              value={prefixDraft ?? savedPrefixes}
              onChange={event => {
                setPrefixDraft(event.target.value)
                setPrefixError(undefined)
              }}
            />
            {prefixError && <p id={`${fieldId}-owned-urls-error`} role="alert" className="mt-1 text-copy-14 text-negative">{prefixError}</p>}
          </div>

          <div>
            <label htmlFor={`${fieldId}-alias`} className={labelClass}>Aliases</label>
            <p className="mb-1.5 text-copy-14 text-secondary">
              Other brand names that may appear in answers.
            </p>
            <div className="flex flex-wrap gap-1.5 mb-2">
              {aliases.map((a) => (
                <span key={a} className="inline-flex min-w-0 max-w-full items-center gap-1 rounded-md border border-default bg-surface-inset px-2 py-1 text-label-13 text-neutral">
                  {a}
                  <button type="button" className="ml-0.5 text-muted hover:text-strong transition-colors" onClick={() => handleRemoveAlias(a)} aria-label={`Remove ${a}`}>×</button>
                </span>
              ))}
            </div>
            <div className="flex items-center gap-2">
              <input
                id={`${fieldId}-alias`}
                className={`${inputClass} flex-1`}
                type="text"
                placeholder="Facebook"
                value={newAlias}
                onChange={(e) => setNewAlias(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), handleAddAlias())}
              />
              <Button type="button" variant="outline" size="sm" disabled={!newAlias.trim()} onClick={handleAddAlias}>
                Add
              </Button>
            </div>
          </div>

          {error && <p role="alert" className="text-copy-14 text-negative">{error}</p>}
          <div className="flex items-center gap-2 pt-2 border-t border-default">
            <Button type="button" disabled={saving || !hasChanges || !displayName.trim() || !canonicalDomain.trim()} onClick={asyncHandler(handleSave)}>
              {saving ? 'Saving...' : 'Save changes'}
            </Button>
            <Button type="button" variant="outline" disabled={saving} onClick={handleCancel}>
              Cancel
            </Button>
          </div>
        </div>
      ) : (
        <div className="material-base overflow-hidden">
          <table className="w-full table-fixed text-label-14 [overflow-wrap:anywhere]">
            <tbody className="@max-[520px]/details:[&>tr]:grid">
              <tr className="border-b border-subtle">
                <th scope="row" className={rowHeading}>Display name</th>
                <td className={rowValue}>{project.displayName || '\u2014'}</td>
              </tr>
              <tr className="border-b border-subtle">
                <th scope="row" className={rowHeading}>Main domain</th>
                <td className={rowValue}>{project.canonicalDomain}</td>
              </tr>
              <tr className="border-b border-subtle">
                <th scope="row" className={rowHeading}>Owned domains</th>
                <td className={rowValue}>
                  {(project.ownedDomains ?? []).length > 0 ? (
                    <div className="flex flex-wrap gap-1.5">
                      {project.ownedDomains.map((d) => (
                        <span key={d} className="min-w-0 rounded-md border border-default bg-surface-inset px-2 py-0.5 text-label-13 text-neutral">{d}</span>
                      ))}
                    </div>
                  ) : (
                    <span className="text-muted">{'\u2014'}</span>
                  )}
                </td>
              </tr>
              <tr className="border-b border-subtle">
                <th scope="row" className={rowHeading}>Owned URL prefixes</th>
                <td className={rowValue}>
                  {project.ownedUrlPrefixes?.length
                    ? project.ownedUrlPrefixes.map(prefix => <div key={prefix}>{prefix}</div>)
                    : <span className="text-muted">{'\u2014'}</span>}
                </td>
              </tr>
              <tr className="border-b border-subtle">
                <th scope="row" className={rowHeading}>Aliases</th>
                <td className={rowValue}>
                  {(project.aliases ?? []).length > 0 ? (
                    <div className="flex flex-wrap gap-1.5">
                      {project.aliases.map((a) => (
                        <span key={a} className="min-w-0 rounded-md border border-default bg-surface-inset px-2 py-0.5 text-label-13 text-neutral">{a}</span>
                      ))}
                    </div>
                  ) : (
                    <span className="text-muted">{'\u2014'}</span>
                  )}
                </td>
              </tr>
              <tr className="border-b border-subtle">
                {/* Setup's name for the project's country and language. */}
                <th scope="row" className={rowHeading}>Market</th>
                <td className={rowValue}>{formatLocaleLabel(project.country, project.language)}</td>
              </tr>
              {project.tags?.length ? (
                <tr className="border-b border-subtle">
                  <th scope="row" className={rowHeading}>Tags</th>
                  <td className={rowValue}>
                    <div className="flex flex-wrap gap-1.5">
                      {project.tags.map((tag) => (
                        <span key={tag} className="min-w-0 rounded-md border border-default bg-surface-inset px-2 py-0.5 text-label-13 text-neutral">{tag}</span>
                      ))}
                    </div>
                  </td>
                </tr>
              ) : null}
              {!isEmbed() && <tr>
                <th scope="row" className={`${rowHeading} align-top @[520px]/details:pt-3.5`}>Search locations</th>
                <td className={rowValue}>
                  {locationError && (
                    <div role="alert" className="mb-2 flex items-center justify-between gap-2 text-copy-13 text-negative">
                      {locationError}
                      <Button type="button" size="sm" variant="ghost" aria-label="Dismiss location error" onClick={() => setLocationError(null)}>×</Button>
                    </div>
                  )}
                  {project.locations?.length > 0 && (
                    <table aria-label="Search locations" className="mb-2 w-full text-left text-copy-13">
                      <tbody className="divide-y divide-default @max-[680px]/details:[&>tr]:grid">
                        {project.locations.map(loc => (
                          <tr key={loc.label}>
                            <th scope="row" className="pr-3 pt-2 text-copy-13-strong text-heading @[680px]/details:w-1/4 @[680px]/details:py-2">
                              {loc.label}
                              {loc.label === project.defaultLocation && <span className="block text-copy-13 text-positive">Default</span>}
                            </th>
                            <td className="py-2 pr-3 text-primary">
                              <span>{loc.city}</span>, {loc.region}, {loc.country}
                              <span className="block text-secondary">{loc.timezone ?? 'No timezone set'}</span>
                            </td>
                            {canChange && <td className="pb-2 @[680px]/details:py-2">
                              <div className="flex flex-wrap items-center gap-2 @[680px]/details:justify-end">
                                {loc.label !== project.defaultLocation && (
                                  <Button type="button" size="sm" variant="ghost" disabled={locationWorking}
                                    onClick={() => { void handleSetDefaultLocation(loc.label) }}
                                    aria-label={`Set ${loc.label} as default search location`}>
                                    Set default
                                  </Button>
                                )}
                                <Button type="button" size="sm" variant="ghost" disabled={locationWorking}
                                  onClick={() => { void handleRemoveLocation(loc.label) }}
                                  aria-label={`Remove search location ${loc.label}`}>
                                  Remove
                                </Button>
                              </div>
                            </td>}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    {!project.locations?.length && !showAddLocation && <p className="text-copy-13 text-secondary">No search locations configured</p>}
                    {!canChange ? null : showAddLocation ? (
                      <div className="w-full space-y-2">
                        <p className="text-copy-14-strong text-secondary">Add search location</p>
                        <div className="grid gap-3 @[520px]/details:grid-cols-2 @[840px]/details:grid-cols-4">
                          <div>
                            <label htmlFor={`${fieldId}-location-label`} className="mb-1 block text-label-14 text-secondary">Label *</label>
                            <input id={`${fieldId}-location-label`} className={inputClass} type="text" value={newLocLabel} onChange={(e) => setNewLocLabel(e.target.value)} placeholder="nyc" />
                          </div>
                          <div>
                            <label htmlFor={`${fieldId}-location-city`} className="mb-1 block text-label-14 text-secondary">City *</label>
                            <input id={`${fieldId}-location-city`} className={inputClass} type="text" value={newLocCity} onChange={(e) => setNewLocCity(e.target.value)} placeholder="New York" />
                          </div>
                          <div>
                            <label htmlFor={`${fieldId}-location-region`} className="mb-1 block text-label-14 text-secondary">Region *</label>
                            <input id={`${fieldId}-location-region`} className={inputClass} type="text" value={newLocRegion} onChange={(e) => setNewLocRegion(e.target.value)} placeholder="NY" />
                          </div>
                          <div>
                            <label htmlFor={`${fieldId}-location-country`} className="mb-1 block text-label-14 text-secondary">Country *</label>
                            <input id={`${fieldId}-location-country`} className={inputClass} type="text" value={newLocCountry} onChange={(e) => setNewLocCountry(e.target.value)} placeholder="US" maxLength={2} />
                          </div>
                          <div className="col-span-full">
                            <label htmlFor={`${fieldId}-location-timezone`} className="mb-1 block text-label-14 text-secondary">Timezone (optional)</label>
                            <input id={`${fieldId}-location-timezone`} className={inputClass} type="text" value={newLocTimezone} onChange={(e) => setNewLocTimezone(e.target.value)} placeholder="America/New_York" />
                          </div>
                        </div>
                        <div className="flex flex-wrap items-center gap-2 pt-1">
                          <Button type="button" size="sm" disabled={locationWorking || !newLocValid} onClick={asyncHandler(handleAddLocation)}>
                            {locationWorking ? 'Adding...' : 'Add search location'}
                          </Button>
                          <Button type="button" size="sm" variant="outline" disabled={locationWorking} onClick={() => { setShowAddLocation(false); setLocationError(null) }}>
                            Cancel
                          </Button>
                        </div>
                      </div>
                    ) : (
                      <Button type="button" size="sm" variant="outline" onClick={() => setShowAddLocation(true)}>
                        + Add search location
                      </Button>
                    )}
                  </div>
                </td>
              </tr>}
            </tbody>
          </table>
        </div>
      )}
      </section>

      <section id="tracking-results" tabIndex={-1} className="page-section scroll-mt-24 focus-visible:outline-offset-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="inline-flex items-center gap-1">
            <h2 className="text-heading-16 text-heading">Tracking results</h2>
            <InfoTooltip text="Each exported row is one query and engine result, including the saved answer and source URLs. Includes completed, partial, and failed checks with saved results. Test runs, provider credentials, and raw provider payloads are excluded." />
          </div>
          <div className="flex flex-wrap gap-2">
            {(['csv', 'json'] as const).map(format => (
              <Button key={format} type="button" variant="outline" size="sm" disabled={exportingFormat !== null}
                onClick={asyncHandler(() => handleResultsExport(format))}>
                {exportingFormat === format ? `Preparing ${format.toUpperCase()}...` : `Download ${format.toUpperCase()}`}
              </Button>
            ))}
          </div>
        </div>
        {resultsExportError && <p role="alert" className="mt-3 text-copy-14 text-negative">{resultsExportError}</p>}
      </section>
    </>
  )
}
