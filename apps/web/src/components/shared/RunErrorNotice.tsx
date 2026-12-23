import { RunStatuses, mayStillBeFilled, providerConnectionName, providerFailureRemedy, runEngineFailures, type RunDetailDto } from '@canonry/canonry-contracts'

import { isDashboardManagedSweeps } from '../../api.js'
import { formatErrorLog } from '../../lib/format-helpers.js'
import { providerDisplayName } from '../../lib/visibility-trend-helpers.js'

/**
 * Why a run, or some of its engines, failed: what to do about each engine that
 * failed, then the stored errors. Worded for the connection, whose account a
 * routed model uses. A run whose missing answers may still be added to it names
 * the command that says so, not a new check. Neither is offered where the
 * deployment starts the checks.
 */
export function RunErrorNotice({ run }: { run: RunDetailDto }) {
  if (!run.error) return null
  const partial = run.status === RunStatuses.partial
  const managed = isDashboardManagedSweeps()
  const mayBeFilled = mayStillBeFilled(run)
  const remedies = runEngineFailures(run).flatMap(engine =>
    providerFailureRemedy(engine, providerDisplayName(providerConnectionName(engine.provider)), managed || mayBeFilled ? 'none' : 'check') ?? [])
  return (
    <div className={`rounded-md border p-3 ${partial ? 'border-caution-800/40 bg-caution-950/20 text-caution' : 'border-negative-800/40 bg-negative-950/20 text-negative'}`}>
      <p className="mb-2 text-copy-14-strong">{partial ? 'Partly finished' : 'Run failed'}</p>
      {/* Two models on one connection can fail the same way. */}
      {[...new Set(remedies)].map(remedy => <p key={remedy} className="mb-2 text-copy-14 text-primary">{remedy}</p>)}
      {mayBeFilled && !managed ? (
        <p className="mb-2 text-copy-14 text-secondary">
          Missing answers: <code className="break-all text-copy-13-mono text-heading">{`cnry run completeness ${run.id}`}</code> says whether they can still be filled in.
        </p>
      ) : null}
      <pre className="max-h-48 overflow-y-auto whitespace-pre-wrap break-words text-copy-13-mono">{formatErrorLog(run.error)}</pre>
    </div>
  )
}
