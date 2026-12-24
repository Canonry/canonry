import { useRef, useState } from 'react'
import { MEASUREMENT_DRAFT_MAX_TARGETS } from '@canonry/canonry-contracts'

import { cn } from '../../../lib/utils.js'
import { ShowMoreRows } from '../../shared/DataTableControls.js'
import { Fold } from '../../shared/Fold.js'
import { Notice } from '../../shared/Notice.js'
import { Field, Fields, TickBox } from '../../shared/SettingRows.js'
import { Button } from '../../ui/button.js'
import { AddPropertyForm } from './AddPropertyForm.js'
import { changeSelection, folderId, folderPages, type SetupImportDraft, type SetupNewProperty, type SetupSitemap } from './setup-model.js'
import {
  ACTION, CELL, HEAD_CELL, HEAD_ROW, ROW, StepActions, StepHeading, StepMark, TABLE, ViewerNotice, type AdvancedMeasurementAccess,
} from './setup-parts.js'
import { counted, countedProperties, folderPath, pageAddress } from './setup-text.js'

export interface AdvancedMeasurementImportStepProps {
  access?: AdvancedMeasurementAccess
  draft: SetupImportDraft
  onDraftChange: (draft: SetupImportDraft) => void
  /** What was read from the typed address. Null until it is read, and again when it is edited. */
  sitemap: SetupSitemap | null
  isReading: boolean
  readError: string | null
  onReadSitemap: () => void
  onImportFolders: () => void
  onImportPattern: () => void
  isImporting: boolean
  propertyCount: number
  /** All pages in the setup, those that are left out or wait for a choice too. */
  pageCount: number
  /** Where the pages in the setup came from. */
  importSummary: string
  onAddProperty: (property: SetupNewProperty) => Promise<string | null>
  onContinue: () => void
  isBusy: boolean
}

const FOLDER_ROWS = 20

export function AdvancedMeasurementImportStep({
  access,
  draft,
  onDraftChange,
  sitemap,
  isReading,
  readError,
  onReadSitemap,
  onImportFolders,
  onImportPattern,
  isImporting,
  propertyCount,
  pageCount,
  importSummary,
  onAddProperty,
  onContinue,
  isBusy,
}: AdvancedMeasurementImportStepProps) {
  const [manual, setManual] = useState(false)
  const [folderRows, setFolderRows] = useState(FOLDER_ROWS)
  const sitemapRef = useRef<HTMLButtonElement>(null)
  const viewer = access === 'viewer'
  const locked = isBusy || isReading
  const folders = sitemap?.folders ?? []
  const picked = folders.filter(folder => draft.folderIds.includes(folderId(folder)))
  const severalHosts = folders.some(folder => folder.host !== folders[0]?.host)
  // At least this many pages are new, because the setup can already have every other one. Skipped pages are not known yet.
  const newPages = draft.skippedPages.trim() ? 0 : Math.max(0, folderPages(picked) - pageCount)
  const tooMany = propertyCount + newPages > MEASUREMENT_DRAFT_MAX_TARGETS

  function closeManual() {
    setManual(false)
    sitemapRef.current?.focus()
  }

  function update(field: Exclude<keyof SetupImportDraft, 'folderIds'>, value: string) {
    onDraftChange({ ...draft, [field]: value })
  }

  const skippedPages = (
    <Field
      size="wide"
      label="Skip pages that contain (optional)"
      htmlFor="advanced-measurement-skipped-pages"
      help="Checks the last part of the page address. Separate words with commas."
    >
      <input
        id="advanced-measurement-skipped-pages"
        value={draft.skippedPages}
        disabled={locked}
        onChange={event => update('skippedPages', event.target.value)}
        placeholder="rooms, archive"
      />
    </Field>
  )

  return (
    <section aria-labelledby="advanced-measurement-import-heading" aria-busy={locked} className="space-y-8">
      <StepHeading id="advanced-measurement-import-heading" description={viewer ? undefined
        : manual ? 'Add a Property that is not in your sitemap.'
          : 'Paste your sitemap, then tick the folders your Properties are in.'}>
        {viewer ? 'Imported pages' : 'Add Properties'}
      </StepHeading>

      {viewer ? <>
        <ViewerNotice />
        <p className="text-copy-15 text-primary">{importSummary}</p>
      </> : <>
        <div className="segmented w-fit" role="group" aria-label="Add Properties method">
          {([['Import sitemap', false], ['Add manually', true]] as const).map(([label, value]) => (
            <button
              key={label}
              ref={value ? undefined : sitemapRef}
              type="button"
              disabled={locked}
              aria-pressed={manual === value}
              onClick={() => setManual(value)}
              className={cn('segmented-option disabled:cursor-not-allowed disabled:opacity-50 pointer-coarse:min-h-11', manual === value && 'segmented-option-active')}
            >
              {label}
            </button>
          ))}
        </div>

        {manual ? <AddPropertyForm onAdd={onAddProperty} onClose={closeManual} /> : <>
          <form noValidate className="max-w-[664px] space-y-3" onSubmit={event => { event.preventDefault(); onReadSitemap() }}>
            <Field size="wide" label="Sitemap URL" htmlFor="advanced-measurement-sitemap-url">
              <div className="flex gap-3">
                <input
                  id="advanced-measurement-sitemap-url"
                  type="url"
                  className="min-w-0 flex-1"
                  value={draft.sitemapUrl}
                  disabled={locked}
                  onChange={event => update('sitemapUrl', event.target.value)}
                  placeholder="https://example.com/sitemap.xml"
                />
                <Button type="submit" variant={sitemap ? 'outline' : 'default'} className={ACTION} disabled={locked || !draft.sitemapUrl.trim()}>
                  {isReading ? 'Reading sitemap…' : sitemap ? 'Read again' : 'Read sitemap'}
                </Button>
              </div>
            </Field>
            {readError ? <p role="alert" className="text-copy-15 text-negative">{readError}</p> : null}
            {sitemap ? (
              <p role="status" className="flex items-center gap-2 text-copy-15 text-secondary">
                <StepMark state="done" />{counted(folderPages(folders), 'page')} found in {counted(folders.length, 'folder')}
              </p>
            ) : null}
          </form>

          {sitemap ? <div>
            <h3 id="advanced-measurement-folders-heading" className="text-heading-18 text-primary">Which folders are your Properties in?</h3>
            <div className="stack-table mt-3 overflow-x-auto">
              <table className={TABLE} aria-labelledby="advanced-measurement-folders-heading">
                <thead>
                  <tr className={HEAD_ROW}>
                    <th scope="col" className={HEAD_CELL}>Folder</th>
                    <th scope="col" className={HEAD_CELL}>Example page</th>
                    <th scope="col" className="h-11 w-24 text-right font-normal">Pages</th>
                  </tr>
                </thead>
                <tbody>
                  {folders.slice(0, folderRows).map(folder => (
                    <tr key={folderId(folder)} className={ROW}>
                      <td className="pr-4 font-medium">
                        <label className="flex min-h-11 cursor-pointer items-center gap-3.5 wrap-anywhere">
                          <TickBox
                            checked={draft.folderIds.includes(folderId(folder))}
                            disabled={locked}
                            onChange={checked => onDraftChange({ ...draft, folderIds: changeSelection(draft.folderIds, folderId(folder), checked) })}
                          />
                          {severalHosts ? folder.host : null}{folderPath(folder.pathTemplate)}
                        </label>
                      </td>
                      <td data-label="Example page" className={cn(CELL, 'text-secondary')}>{pageAddress(folder.exampleUrl)}</td>
                      <td data-label="Pages" className="text-right tabular-nums">{folder.pages.toLocaleString('en-US')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <ShowMoreRows
              visibleCount={Math.min(folderRows, folders.length)}
              totalCount={folders.length}
              itemLabel="folders"
              initialLimit={FOLDER_ROWS}
              onShowMore={() => setFolderRows(rows => rows + 100)}
            />
          </div> : null}

          {sitemap ? skippedPages : null}

          <Fold strong summary="Type a URL pattern instead">
            <form className="max-w-[664px] space-y-5 pt-2 pb-2" onSubmit={event => { event.preventDefault(); onImportPattern() }}>
              <Fields one>
                <Field
                  label="Example Property page"
                  htmlFor="advanced-measurement-example-property-url"
                  help="Every page in the same folder is imported."
                >
                  <input
                    id="advanced-measurement-example-property-url"
                    type="url"
                    value={draft.examplePropertyUrl}
                    disabled={locked}
                    onChange={event => update('examplePropertyUrl', event.target.value)}
                    placeholder="https://example.com/products/example"
                  />
                </Field>
                <Field
                  label="Property URL pattern"
                  htmlFor="advanced-measurement-property-path-pattern"
                  help="Use it instead of an example page. Put * where the Property’s part of the address is."
                >
                  <input
                    id="advanced-measurement-property-path-pattern"
                    value={draft.propertyPathPattern}
                    disabled={locked}
                    onChange={event => update('propertyPathPattern', event.target.value)}
                    placeholder="/products/*"
                  />
                </Field>
                <Field label="Use URLs from this domain" htmlFor="advanced-measurement-preferred-host">
                  <input
                    id="advanced-measurement-preferred-host"
                    value={draft.preferredHost}
                    disabled={locked}
                    onChange={event => update('preferredHost', event.target.value)}
                    placeholder="example.com"
                  />
                </Field>
                <div className="grid gap-x-6 gap-y-5 sm:grid-cols-2">
                  <Field className="w-full" label="Additional URL domain" htmlFor="advanced-measurement-additional-host">
                    <input
                      id="advanced-measurement-additional-host"
                      value={draft.additionalHost}
                      disabled={locked}
                      onChange={event => update('additionalHost', event.target.value)}
                      placeholder="properties.example.com"
                    />
                  </Field>
                  <Field className="w-full" label="Additional URL pattern" htmlFor="advanced-measurement-additional-path-pattern">
                    <input
                      id="advanced-measurement-additional-path-pattern"
                      value={draft.additionalPathPattern}
                      disabled={locked}
                      onChange={event => update('additionalPathPattern', event.target.value)}
                      placeholder="/*"
                    />
                  </Field>
                  <p className="-mt-3 text-copy-14 text-secondary sm:col-span-2">Use both fields when each Property also has a matching page on another domain.</p>
                </div>
                {sitemap ? null : skippedPages}
              </Fields>
              <Button
                type="submit"
                variant="outline"
                className={ACTION}
                disabled={locked || !draft.sitemapUrl.trim() || (!draft.examplePropertyUrl.trim() && !draft.propertyPathPattern.trim())}
              >
                {isImporting ? 'Adding pages…' : 'Import with this pattern'}
              </Button>
            </form>
          </Fold>
        </>}

        {tooMany && !manual ? (
          <Notice tone="caution">
            <p>A setup measures up to {countedProperties(MEASUREMENT_DRAFT_MAX_TARGETS)}, and this is more.</p>
            <p className="text-secondary">Tick smaller folders, skip pages by a word in their address, or leave Properties out in the next step.</p>
          </Notice>
        ) : null}

        {propertyCount > 0 ? (
          <p role="status" className="text-copy-15 text-secondary">
            {countedProperties(propertyCount)} {propertyCount === 1 ? 'is' : 'are'} in this setup.{manual ? '' : ' New pages are added, and nothing is removed.'}
          </p>
        ) : null}

        <StepActions>
          {picked.length > 0 && !manual ? (
            <Button type="button" className={ACTION} disabled={locked} onClick={onImportFolders}>
              {isImporting ? 'Adding pages…' : `Continue with ${draft.skippedPages.trim() ? 'up to ' : ''}${counted(folderPages(picked), 'page')}`}
            </Button>
          ) : (
            <Button type="button" className={ACTION} disabled={locked || propertyCount === 0} onClick={onContinue}>
              {propertyCount > 0 ? `Continue with ${countedProperties(propertyCount)}` : sitemap && !manual ? 'Tick a folder to continue' : 'Continue'}
            </Button>
          )}
        </StepActions>
      </>}
    </section>
  )
}
