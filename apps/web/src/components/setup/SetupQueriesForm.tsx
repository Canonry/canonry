import type { ReactNode } from 'react'
import { isOpenRouterRoute } from '@canonry/canonry-contracts'

import { asyncHandler } from '../../lib/async-handler.js'
import { CopyPrompt } from '../shared/CopyPrompt.js'
import { Fold } from '../shared/Fold.js'
import { InfoTooltip } from '../shared/InfoTooltip.js'
import { Notice } from '../shared/Notice.js'
import { Field } from '../shared/SettingRows.js'
import { ToneBadge } from '../shared/ToneBadge.js'
import { Button } from '../ui/button.js'
import type { SetupQueries } from './use-setup-queries.js'

/**
 * The "Add queries" step: the saved list, or the form that edits it, with
 * engine suggestions and agent research behind disclosures. The caller puts
 * it on its own surface.
 */
export function SetupQueriesForm({
  queries,
  headingLevel,
  loading,
  loadFailed,
  onRetryLoad,
  onBack,
  note,
  skipAction,
  saveVariant,
}: {
  queries: SetupQueries
  /** h2 on a setup page; h3 inside the tracker's row, whose title is the h2. */
  headingLevel: 'h2' | 'h3'
  /** The saved queries are still loading. */
  loading: boolean
  /** The saved queries could not be read. */
  loadFailed: boolean
  onRetryLoad: () => void
  onBack: () => void
  /** A line under the list, such as which queries count as branded. */
  note?: ReactNode
  /** Leaves setup without saving queries. */
  skipAction?: ReactNode
  /** Secondary while another form on the same surface carries the primary action. */
  saveVariant: 'default' | 'secondary'
}) {
  const Heading = headingLevel
  const count = queries.parsed.length
  const locked = queries.generating || queries.saving
  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Heading id="setup-queries-heading" className={headingLevel === 'h3' ? 'text-heading-16 text-primary' : 'text-heading-18 text-primary'}>Add queries</Heading>
          <InfoTooltip text="Queries your customers ask AI assistants, one per line. You can refine the list later." />
        </div>
        {loading ? (
          <ToneBadge tone="neutral">Loading</ToneBadge>
        ) : loadFailed ? (
          <ToneBadge tone="negative">Load failed</ToneBadge>
        ) : queries.saved ? (
          <ToneBadge tone="positive">{count} saved</ToneBadge>
        ) : (
          <ToneBadge tone="neutral">{count} quer{count !== 1 ? 'ies' : 'y'}</ToneBadge>
        )}
      </div>
      {loading ? (
        <p role="status" className="text-copy-14 text-secondary">Loading saved queries…</p>
      ) : loadFailed ? (
        <>
          <Notice tone="negative" role="alert"><p>Saved queries could not be loaded. Retry before changing the list.</p></Notice>
          <div className="setup-nav">
            <Button type="button" variant="outline" size="lg" onClick={onBack}>Back</Button>
            <Button type="button" size="lg" onClick={onRetryLoad}>Retry loading queries</Button>
          </div>
        </>
      ) : queries.saved ? (
        <>
          <ul className="divide-y divide-(--line-row) border-y border-(--line-row) [overflow-wrap:anywhere]">
            {queries.parsed.map(query => <li key={query} className="py-2.5 text-copy-15 text-primary">{query}</li>)}
          </ul>
          <div className="setup-nav">
            <Button type="button" variant="outline" size="lg" onClick={onBack}>Back</Button>
            <Button type="button" variant="outline" size="lg" onClick={() => queries.setText(queries.text)}>Edit queries</Button>
            <Button type="button" size="lg" onClick={queries.continueWithSaved}>Continue</Button>
          </div>
        </>
      ) : (
        <>
          <Field label="Queries (one per line)" htmlFor="queries" className="w-full">
            <textarea
              id="queries"
              rows={6}
              placeholder="One query per line"
              value={queries.text}
              readOnly={queries.saving}
              onChange={(e) => queries.setText(e.target.value)}
            />
          </Field>
          {queries.conflictingQueries ? (
            <Notice
              tone="caution"
              role="alert"
              action={(
                <div className="flex flex-wrap gap-2">
                  <Button type="button" variant="outline" size="lg" disabled={locked} onClick={queries.reset}>Use saved list</Button>
                  <Button type="button" size="lg" disabled={locked} onClick={queries.combine}>Combine lists</Button>
                </div>
              )}
            >
              <p>Your draft may be out of date. Combine both lists to review them before saving, or use the saved list to discard your draft.</p>
              {queries.conflictingQueries.length ? (
                <ul aria-label="Saved queries" className="mt-2 max-h-48 list-disc overflow-y-auto pl-5 text-copy-14 text-secondary [overflow-wrap:anywhere]">
                  {queries.conflictingQueries.map(query => <li key={query}>{query}</li>)}
                </ul>
              ) : <p className="mt-2 text-copy-14 text-secondary">No queries are saved.</p>}
            </Notice>
          ) : null}
          {note}
          {queries.generateProviders.length > 0 ? (
            <Fold summary="Generate query suggestions">
              <div className="flex flex-wrap items-end gap-3">
                <Field label="Provider" htmlFor="gen-provider" className="w-auto min-w-0 grow basis-52">
                  <select id="gen-provider" value={queries.selectedProvider} onChange={(e) => queries.setSelectedProvider(e.target.value)}>
                    {queries.generateProviders.map((p) => (
                      <option key={p.name} value={p.name}>{p.displayName ?? p.name}{p.model && !isOpenRouterRoute(p.name) ? ` (${p.model})` : ''}</option>
                    ))}
                  </select>
                </Field>
                <Field label="Count" htmlFor="gen-count" className="w-24">
                  <select id="gen-count" value={queries.generateCount} onChange={(e) => queries.setGenerateCount(Number(e.target.value))}>
                    {[3, 5, 10, 15, 20].map((n) => (
                      <option key={n} value={n}>{n}</option>
                    ))}
                  </select>
                </Field>
                <Button type="button" variant="outline" size="lg" disabled={queries.generating || queries.saving || !queries.selectedProvider} onClick={asyncHandler(queries.generate)}>
                  {queries.generating ? 'Analyzing site…' : 'Generate'}
                </Button>
              </div>
              {queries.generateError ? <p role="alert" className="mt-3 text-copy-14 text-negative">{queries.generateError}</p> : null}
              {/* Always mounted, so the count is announced when it appears. */}
              <p role="status" className={queries.generatedDuplicates > 0 ? 'mt-3 text-copy-14 text-secondary' : undefined}>
                {queries.generatedDuplicates > 0 ? `${queries.generatedDuplicates} ${queries.generatedDuplicates === 1 ? 'duplicate' : 'duplicates'} skipped` : ''}
              </p>
            </Fold>
          ) : null}
          <Fold summary="Research queries with your agent">
            <CopyPrompt compact title="Find queries with your agent" detail="It proposes a list for you to paste here. It changes nothing." prompt={queries.researchPrompt} />
          </Fold>
          {queries.error && !queries.conflictingQueries ? <p role="alert" className="text-copy-14 text-negative">{queries.error}</p> : null}
          <div className="setup-nav">
            <Button type="button" variant="outline" size="lg" disabled={queries.saving} onClick={onBack}>Back</Button>
            {skipAction}
            <Button type="button" size="lg" variant={saveVariant} disabled={count === 0 || queries.saving || queries.generating || !!queries.conflictingQueries} onClick={asyncHandler(queries.save)}>
              {queries.saving ? 'Saving…' : `Save ${count} quer${count !== 1 ? 'ies' : 'y'}`}
            </Button>
          </div>
        </>
      )}
    </div>
  )
}
