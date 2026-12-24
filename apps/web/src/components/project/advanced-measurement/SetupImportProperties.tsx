import { useEffect, useId, useRef, useState } from 'react'

import { cn } from '../../../lib/utils.js'
import { Button } from '../../ui/button.js'
import { DataTableSearch } from '../../shared/DataTableControls.js'
import { Fold } from '../../shared/Fold.js'
import { InfoTooltip } from '../../shared/InfoTooltip.js'
import { Field, Fields, TickBox } from '../../shared/SettingRows.js'
import { ToneBadge } from '../../shared/ToneBadge.js'
import { ACTION, CELL, HEAD_CELL, HEAD_ROW, ROW, StepActions, StepHeading, TABLE, ViewerNotice } from './setup-parts.js'

export type AdvancedMeasurementSetupStep = 'import' | 'properties'
export type AdvancedMeasurementReviewState = 'idle' | 'reviewing' | 'error'
export type AdvancedMeasurementPropertiesState = 'ready' | 'loading' | 'error'
export type AdvancedMeasurementPropertyState = 'proposed' | 'confirmed' | 'excluded'

export interface AdvancedMeasurementImportDraft {
  sitemapUrl: string
  examplePropertyUrl: string
  preferredHost: string
  propertyPathPattern: string
  additionalHost: string
  additionalPathPattern: string
  excludedPaths: string
}

export interface AdvancedMeasurementProperty {
  id: string
  name: string
  url: string
  urls?: readonly string[]
  state: AdvancedMeasurementPropertyState
}

export interface AdvancedMeasurementImportPropertiesProps {
  activeStep: AdvancedMeasurementSetupStep
  canEdit: boolean
  importDraft: AdvancedMeasurementImportDraft
  onImportDraftChange: (next: AdvancedMeasurementImportDraft) => void
  onReviewSitemap: (draft: AdvancedMeasurementImportDraft) => void
  reviewState: AdvancedMeasurementReviewState
  properties: readonly AdvancedMeasurementProperty[]
  propertiesState: AdvancedMeasurementPropertiesState
  propertiesSearch: string
  onPropertiesSearchChange: (next: string) => void
  selectedPropertyIds: readonly string[]
  onSelectedPropertyIdsChange: (next: readonly string[]) => void
  onContinue: (selectedPropertyIds: readonly string[]) => void
  isContinuing?: boolean
  onRetryProperties: () => void
  onReturnToImport: () => void
  maxVisibleProperties?: number
  onShowAllProperties?: () => void
  onAddProperty?: (input: DraftPropertyInput) => Promise<boolean>
}

const propertyStatePresentation = {
  proposed: { label: 'New', tone: 'caution' },
  confirmed: { label: 'Included', tone: 'positive' },
  excluded: { label: 'Excluded', tone: 'neutral' },
} as const

function normalizedSearch(value: string): string {
  return value.trim().toLocaleLowerCase()
}

function matchesSearch(property: AdvancedMeasurementProperty, query: string): boolean {
  if (!query) return true
  return `${property.name} ${(property.urls ?? [property.url]).join(' ')}`.toLocaleLowerCase().includes(query)
}

function PropertyUrls({ property }: { property: AdvancedMeasurementProperty }) {
  const urls = property.urls ?? [property.url]
  if (urls.length <= 1) return <span>{urls[0] ?? 'No URL'}</span>
  return (
    <Fold summary={`${urls.length} URLs`}>
      <ul className="space-y-1">
        {urls.map(url => <li key={url} className="break-all">{url}</li>)}
      </ul>
    </Fold>
  )
}

function ImportStep({
  canEdit,
  draft,
  onDraftChange,
  onReviewSitemap,
  reviewState,
  onAddProperty,
  propertyCount,
  onContinue,
  isBusy,
}: {
  canEdit: boolean
  draft: AdvancedMeasurementImportDraft
  onDraftChange: (next: AdvancedMeasurementImportDraft) => void
  onReviewSitemap: (draft: AdvancedMeasurementImportDraft) => void
  reviewState: AdvancedMeasurementReviewState
  onAddProperty?: (input: DraftPropertyInput) => Promise<boolean>
  propertyCount: number
  onContinue: () => void
  isBusy: boolean
}) {
  const [manual, setManual] = useState(false)
  const inputDisabled = !canEdit || isBusy || reviewState === 'reviewing'
  const reviewDisabled = inputDisabled
    || !draft.sitemapUrl.trim()
    || (!draft.examplePropertyUrl.trim() && !draft.propertyPathPattern.trim())

  function updateDraft(field: keyof AdvancedMeasurementImportDraft, value: string) {
    onDraftChange({ ...draft, [field]: value })
  }

  return (
    <section aria-labelledby="advanced-measurement-import-heading" aria-busy={reviewState === 'reviewing'} className="max-w-[664px] space-y-6">
      <StepHeading id="advanced-measurement-import-heading">Add Properties</StepHeading>

      {!canEdit ? <ViewerNotice /> : null}

      {canEdit && onAddProperty ? <div className="segmented w-fit" role="group" aria-label="Add Properties method">
        {([['Import sitemap', false], ['Add manually', true]] as const).map(([label, value]) => (
          <button
            key={label}
            type="button"
            disabled={inputDisabled}
            aria-pressed={manual === value}
            onClick={() => setManual(value)}
            className={cn('segmented-option disabled:cursor-not-allowed disabled:opacity-50 pointer-coarse:min-h-11', manual === value && 'segmented-option-active')}
          >
            {label}
          </button>
        ))}
      </div> : null}

      {manual && onAddProperty ? <>
        <DraftPropertyEditor onSave={onAddProperty} onCancel={() => setManual(false)} />
        {propertyCount > 0 ? <div className="flex flex-wrap items-center justify-between gap-3 border-t border-(--line-row) pt-6">
          <p role="status" className="text-copy-15 text-secondary">{propertyCount} {propertyCount === 1 ? 'Property' : 'Properties'} added</p>
          <Button type="button" className={ACTION} disabled={inputDisabled} onClick={onContinue}>Continue with {propertyCount} {propertyCount === 1 ? 'Property' : 'Properties'}</Button>
        </div> : null}
      </> : (

      <form
        className="space-y-6"
        onSubmit={event => {
          event.preventDefault()
          if (reviewDisabled) return
          onReviewSitemap(draft)
        }}
      >
        <Fields one>
          <Field label="Sitemap URL" htmlFor="advanced-measurement-sitemap-url">
            <input
              id="advanced-measurement-sitemap-url"
              type="url"
              value={draft.sitemapUrl}
              disabled={inputDisabled}
              onChange={event => updateDraft('sitemapUrl', event.target.value)}
              placeholder="https://example.com/sitemap.xml"
            />
          </Field>
          <Field
            label="Example Property page"
            htmlFor="advanced-measurement-example-property-url"
            help="This shows Canonry the Property URL pattern. Or enter the pattern under More import options."
          >
            <input
              id="advanced-measurement-example-property-url"
              type="url"
              required={!draft.propertyPathPattern.trim()}
              value={draft.examplePropertyUrl}
              disabled={inputDisabled}
              onChange={event => updateDraft('examplePropertyUrl', event.target.value)}
              placeholder="https://example.com/products/example"
            />
          </Field>
        </Fields>

        <Fold strong summary="More import options">
          <Fields one className="pt-2 pb-2">
            <Field label="Use URLs from this domain" htmlFor="advanced-measurement-preferred-host">
              <input
                id="advanced-measurement-preferred-host"
                value={draft.preferredHost}
                disabled={inputDisabled}
                onChange={event => updateDraft('preferredHost', event.target.value)}
                placeholder="example.com"
              />
            </Field>
            <Field label="Property URL pattern" htmlFor="advanced-measurement-property-path-pattern">
              <input
                id="advanced-measurement-property-path-pattern"
                value={draft.propertyPathPattern}
                disabled={inputDisabled}
                onChange={event => updateDraft('propertyPathPattern', event.target.value)}
                placeholder="/products/*"
              />
            </Field>
            <div className="grid gap-x-6 gap-y-5 sm:grid-cols-2">
              <Field className="w-full" label="Additional URL domain" htmlFor="advanced-measurement-additional-host">
                <input
                  id="advanced-measurement-additional-host"
                  value={draft.additionalHost}
                  disabled={inputDisabled}
                  onChange={event => updateDraft('additionalHost', event.target.value)}
                  placeholder="properties.example.com"
                />
              </Field>
              <Field className="w-full" label="Additional URL pattern" htmlFor="advanced-measurement-additional-path-pattern">
                <input
                  id="advanced-measurement-additional-path-pattern"
                  value={draft.additionalPathPattern}
                  disabled={inputDisabled}
                  onChange={event => updateDraft('additionalPathPattern', event.target.value)}
                  placeholder="/*"
                />
              </Field>
              <p className="-mt-3 text-copy-14 text-secondary sm:col-span-2">Use both fields when each Property also has a matching page on another domain.</p>
            </div>
            <Field
              label="Ignore these URL paths"
              htmlFor="advanced-measurement-excluded-paths"
              help="One path per line. Use * at the beginning or end to match similar pages."
            >
              <textarea
                id="advanced-measurement-excluded-paths"
                value={draft.excludedPaths}
                disabled={inputDisabled}
                onChange={event => updateDraft('excludedPaths', event.target.value)}
                placeholder="/products/archive"
                rows={3}
              />
            </Field>
          </Fields>
        </Fold>

        <Button type="submit" className={ACTION} disabled={reviewDisabled}>
          {reviewState === 'reviewing' ? 'Reviewing sitemap…' : 'Review sitemap'}
        </Button>
      </form>
      )}
    </section>
  )
}

function PropertiesStep({
  canEdit,
  properties,
  propertiesState,
  propertiesSearch,
  onPropertiesSearchChange,
  selectedPropertyIds,
  onSelectedPropertyIdsChange,
  onContinue,
  isContinuing = false,
  onRetryProperties,
  onReturnToImport,
  maxVisibleProperties,
  onShowAllProperties,
}: Omit<AdvancedMeasurementImportPropertiesProps, 'activeStep' | 'importDraft' | 'onImportDraftChange' | 'onReviewSitemap' | 'reviewState'>) {
  const query = normalizedSearch(propertiesSearch)
  const filteredProperties = properties.filter(property => matchesSearch(property, query))
  const maximum = Math.max(1, maxVisibleProperties ?? filteredProperties.length)
  const visibleProperties = filteredProperties.slice(0, maximum)
  const selectedPropertyIdSet = new Set(selectedPropertyIds)
  const selectedIds = properties
    .filter(property => selectedPropertyIdSet.has(property.id))
    .map(property => property.id)
  const hasHiddenProperties = visibleProperties.length < filteredProperties.length

  function updateSelection(nextSelection: Iterable<string>) {
    const nextIds = new Set(nextSelection)
    onSelectedPropertyIdsChange(properties.filter(property => nextIds.has(property.id)).map(property => property.id))
  }

  function toggleProperty(id: string, selected: boolean) {
    if (!canEdit || isContinuing) return
    const current = new Set(selectedIds)
    if (selected) current.add(id)
    else current.delete(id)
    updateSelection(current)
  }

  function selectAllShown() {
    if (!canEdit || isContinuing) return
    updateSelection([...selectedIds, ...visibleProperties.map(property => property.id)])
  }

  function clearSelection() {
    if (!canEdit || isContinuing) return
    onSelectedPropertyIdsChange([])
  }

  function continueSetup() {
    if (!canEdit || isContinuing || selectedIds.length === 0) return
    onContinue(selectedIds)
  }

  return (
    <section aria-labelledby="advanced-measurement-properties-heading" aria-busy={propertiesState === 'loading' || isContinuing} className="space-y-6">
      <StepHeading
        id="advanced-measurement-properties-heading"
        description={canEdit ? 'Choose the Properties to include, then continue.' : 'Viewing only. Property changes are unavailable.'}
      >
        Properties
      </StepHeading>

      {propertiesState === 'loading' ? (
        <div>
          <p role="status" className="text-copy-15 text-primary">Loading Properties…</p>
          <p className="mt-1 text-copy-15 text-secondary">If this does not finish, refresh the list.</p>
          <Button type="button" variant="outline" className={cn(ACTION, 'mt-4')} onClick={onRetryProperties}>Refresh Properties</Button>
        </div>
      ) : null}

      {propertiesState === 'error' ? (
        <div>
          <p role="alert" className="text-copy-15 text-negative">Could not load Properties. Retry to request the current list.</p>
          <Button type="button" variant="outline" className={cn(ACTION, 'mt-4')} onClick={onRetryProperties}>Retry</Button>
        </div>
      ) : null}

      {propertiesState === 'ready' && properties.length === 0 ? (
        <div className="grid place-items-center gap-3 py-16 text-center">
          <h3 className="text-heading-18 text-primary">No Properties were found</h3>
          <p className="text-copy-15 text-secondary">Check the sitemap and review it again.</p>
          <Button type="button" variant="outline" className={ACTION} disabled={!canEdit} onClick={onReturnToImport}>Review sitemap</Button>
        </div>
      ) : null}

      {propertiesState === 'ready' && properties.length > 0 ? (
        <div>
          <div className="flex flex-wrap items-center gap-3">
            <DataTableSearch className="max-w-sm flex-auto" label="Search Properties" placeholder="Search Properties" value={propertiesSearch} disabled={isContinuing} onChange={onPropertiesSearchChange} />
            {canEdit ? (
              <>
                <Button type="button" variant="outline" className={ACTION} disabled={isContinuing} onClick={selectAllShown}>Select all shown</Button>
                <Button type="button" variant="ghost" className={ACTION} disabled={isContinuing || selectedIds.length === 0} onClick={clearSelection}>Clear selection</Button>
              </>
            ) : null}
          </div>

          {filteredProperties.length === 0 ? (
            <div className="mt-4 border-t border-(--line-control) py-10 text-copy-15 text-secondary">
              <p>No Properties match this search.</p>
              <p className="mt-1">Clear the search or review the sitemap again.</p>
              <Button type="button" variant="outline" className={cn(ACTION, 'mt-4')} disabled={!canEdit} onClick={onReturnToImport}>Review sitemap</Button>
            </div>
          ) : (
            <>
              <div className="mt-4 flex flex-wrap items-center justify-between gap-x-6 gap-y-1 text-copy-14 text-secondary">
                <p>Showing {visibleProperties.length} of {filteredProperties.length} Properties</p>
                <p>{selectedIds.length} of {properties.length} selected</p>
              </div>
              <div className="stack-table mt-2 overflow-x-auto">
                <table className={TABLE} aria-label="Properties to review">
                  <thead>
                    <tr className={HEAD_ROW}>
                      <th scope="col" className={HEAD_CELL}>Property</th>
                      <th scope="col" className={cn(HEAD_CELL, 'w-[44%]')}>URL</th>
                      <th scope="col" className={cn(HEAD_CELL, 'w-[130px]')}>State</th>
                      {canEdit ? <th scope="col" className="h-11 w-18 text-right font-normal">Include</th> : null}
                    </tr>
                  </thead>
                  <tbody>
                    {visibleProperties.map(property => {
                      const presentation = propertyStatePresentation[property.state]
                      return (
                        <tr key={property.id} className={ROW}>
                          <td className={cn(CELL, 'font-medium')}>{property.name}</td>
                          <td data-label="URL" className={cn(CELL, 'text-copy-14 text-secondary')}><PropertyUrls property={property} /></td>
                          <td data-label="State" className={CELL}><ToneBadge tone={presentation.tone}>{presentation.label}</ToneBadge></td>
                          {canEdit ? <td className="w-11">
                            <label className="-mr-3 ml-auto flex size-11 cursor-pointer items-center justify-center">
                              <TickBox
                                aria-label={`Select ${property.name}`}
                                checked={selectedIds.includes(property.id)}
                                disabled={isContinuing}
                                onChange={selected => toggleProperty(property.id, selected)}
                              />
                            </label>
                          </td> : null}
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
              {hasHiddenProperties && onShowAllProperties ? <Button type="button" variant="outline" className={cn(ACTION, 'mt-4')} disabled={isContinuing} onClick={onShowAllProperties}>Show all Properties</Button> : null}
            </>
          )}
          {canEdit ? (
            <StepActions className="mt-8">
              <Button type="button" variant="outline" className={ACTION} disabled={isContinuing} onClick={onReturnToImport}>Add Properties</Button>
              <Button type="button" className={ACTION} disabled={isContinuing || selectedIds.length === 0} onClick={continueSetup}>
                {isContinuing ? 'Saving Properties…' : `Continue with ${selectedIds.length} ${selectedIds.length === 1 ? 'Property' : 'Properties'}`}
              </Button>
            </StepActions>
          ) : null}
        </div>
      ) : null}
    </section>
  )
}

export function SetupImportProperties(props: AdvancedMeasurementImportPropertiesProps) {
  if (props.activeStep === 'import') {
    return (
      <ImportStep
        canEdit={props.canEdit}
        draft={props.importDraft}
        onDraftChange={props.onImportDraftChange}
        onReviewSitemap={props.onReviewSitemap}
        reviewState={props.reviewState}
        onAddProperty={props.onAddProperty}
        propertyCount={props.properties.filter(property => property.state === 'confirmed').length}
        onContinue={() => props.onContinue(props.selectedPropertyIds)}
        isBusy={props.isContinuing ?? false}
      />
    )
  }

  return <PropertiesStep {...props} />
}

export interface DraftPropertyIdentity {
  id: string
  name: string
  aliases: readonly string[]
  identityAliases: readonly string[]
  urls: readonly string[]
}

export interface DraftPropertyInput {
  name: string
  aliases: string[]
  identityAliases: string[]
  urls: string[]
}

/** Uses the draft's actual matching names, not a display label inferred from a URL. */
export function DraftPropertyEditor({ property, onSave, onCancel }: {
  property?: DraftPropertyIdentity
  onSave: (input: DraftPropertyInput) => Promise<boolean>
  onCancel: () => void
}) {
  const fieldId = useId()
  const nameRef = useRef<HTMLInputElement>(null)
  const returnFocusRef = useRef(false)
  const [name, setName] = useState(property?.name ?? '')
  const [aliases, setAliases] = useState(property?.aliases.join('\n') ?? '')
  const [qualified, setQualified] = useState(property?.identityAliases.join('\n') ?? '')
  const [url, setUrl] = useState('')
  const [saving, setSaving] = useState(false)

  useEffect(() => { nameRef.current?.focus() }, [])
  useEffect(() => {
    if (!saving && returnFocusRef.current) {
      returnFocusRef.current = false
      nameRef.current?.focus()
    }
  }, [saving, name])

  async function save() {
    setSaving(true)
    try {
      const saved = await onSave({
        name: name.trim(),
        aliases: property ? aliases.split('\n').map(value => value.trim()).filter(Boolean) : [name.trim()],
        identityAliases: qualified.split('\n').map(value => value.trim()).filter(Boolean),
        urls: property ? [...property.urls] : [url.trim()],
      })
      if (saved && !property) {
        setName('')
        setUrl('')
        setQualified('')
        returnFocusRef.current = true
      }
    } finally {
      setSaving(false)
    }
  }

  return (
    <form className="max-w-[664px] space-y-6" onSubmit={event => { event.preventDefault(); void save() }} aria-busy={saving}>
      <Fields one>
        <Field label="Property name" htmlFor={`${fieldId}-name`}>
          <input ref={nameRef} id={`${fieldId}-name`} required value={name} disabled={saving} onChange={event => setName(event.target.value)} />
        </Field>
        {property ? <>
          <Field
            label="Names that count as a mention"
            htmlFor={`${fieldId}-names`}
            help={<span id={`${fieldId}-names-help`}>One name per line. Use names for this specific Property; a shared brand name also matches other Properties.</span>}
          >
            <textarea id={`${fieldId}-names`} value={aliases} disabled={saving} onChange={event => setAliases(event.target.value)} rows={3} aria-describedby={`${fieldId}-names-help`} />
          </Field>
          <Fold strong summary="Qualified names (optional)">
            <Field size="wide" label="Longer names that distinguish this Property when a plain name is shared." htmlFor={`${fieldId}-qualified`}>
              <textarea id={`${fieldId}-qualified`} value={qualified} disabled={saving} onChange={event => setQualified(event.target.value)} rows={3} />
            </Field>
          </Fold>
        </> : (
          <Field
            label="Property page URL"
            htmlFor={`${fieldId}-url`}
            help="The name matches mentions; the page URL matches citations. You can review both before publishing."
          >
            <input id={`${fieldId}-url`} type="url" pattern="https?://.*" title="Enter a full http or https page URL" required value={url} disabled={saving} onChange={event => setUrl(event.target.value)} placeholder="https://example.com/products/example" />
          </Field>
        )}
      </Fields>
      <div className="flex flex-wrap gap-3">
        <Button type="submit" className={ACTION} disabled={saving || !name.trim()}>{saving ? 'Saving…' : property ? 'Save Property' : 'Add Property'}</Button>
        <Button type="button" variant="outline" className={ACTION} disabled={saving} onClick={onCancel}>Cancel</Button>
      </div>
    </form>
  )
}

export function PropertyIdentityReview({ properties, onSave, onEditingChange }: {
  properties: readonly DraftPropertyIdentity[]
  onSave?: (id: string, input: DraftPropertyInput) => Promise<boolean>
  onEditingChange?: (editing: boolean) => void
}) {
  const [editing, setEditing] = useState<string | null>(null)
  const [limit, setLimit] = useState(20)
  function edit(id: string | null) {
    setEditing(id)
    onEditingChange?.(id !== null)
  }
  return (
    <section aria-label="Property matching">
      <div className="flex items-center gap-1">
        <h3 className="text-heading-18 text-primary">Property matching</h3>
        <InfoTooltip text="Check the names and URLs used to measure each Property. Display names alone do not change matching." />
      </div>
      <ul className="mt-3 border-t border-(--line-control)">
        {properties.slice(0, limit).map(property => <li key={property.id} className="border-b border-(--line-row) py-4">
          {editing === property.id && onSave ? <DraftPropertyEditor property={property} onCancel={() => edit(null)} onSave={async input => {
            const saved = await onSave(property.id, input)
            if (saved) edit(null)
            return saved
          }} /> : <>
            <div className="flex min-h-8 items-center justify-between gap-3">
              <h4 className="text-copy-15-strong text-primary">{property.name}</h4>
              {onSave ? <Button type="button" size="sm" variant="outline" disabled={editing !== null} aria-label={`Edit matching for ${property.name}`} onClick={() => edit(property.id)}>Edit names</Button> : null}
            </div>
            <dl className="mt-1 grid gap-x-6 gap-y-1 text-copy-14 sm:grid-cols-[120px_minmax(0,1fr)]">
              <dt className="text-secondary">Mention names</dt><dd className="wrap-anywhere text-primary">{property.aliases.length > 0 ? property.aliases.join(', ') : 'No names configured'}</dd>
              {property.identityAliases.length > 0 ? <><dt className="text-secondary">Qualified names</dt><dd className="wrap-anywhere text-primary">{property.identityAliases.join(', ')}</dd></> : null}
              <dt className="text-secondary">Citation URLs</dt><dd className="wrap-anywhere text-primary">{property.urls.length > 0 ? property.urls.join(', ') : 'No citation URLs configured'}</dd>
            </dl>
          </>}
        </li>)}
      </ul>
      {properties.length > limit ? <Button type="button" variant="outline" className={cn(ACTION, 'mt-4')} onClick={() => setLimit(value => value + 20)}>Show more Properties</Button> : null}
    </section>
  )
}
