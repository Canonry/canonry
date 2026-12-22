import { RunStatuses, providerConnectionName, providerFailureRemedy, type RunErrorDto, type RunStatus } from '@canonry/canonry-contracts'

import { formatErrorLog } from '../../lib/format-helpers.js'
import { providerDisplayName } from '../../lib/visibility-trend-helpers.js'

/**
 * Why a run, or some of its engines, failed: what to do about each engine that
 * failed, then the stored errors. Worded for the connection, whose account a
 * routed model uses. A skipped engine adds no sentence: its message already
 * says when it is called again and how to call it sooner.
 */
export function RunErrorNotice({ status, error }: { status: RunStatus; error: RunErrorDto }) {
  const remedies = Object.entries(error.providers ?? {}).flatMap(([provider, detail]) => {
    const remedy = detail.skipped ? null : providerFailureRemedy(detail.code, providerDisplayName(providerConnectionName(provider)))
    return remedy ? [remedy] : []
  })
  return (
    <div className="rounded-md border border-negative-800/40 bg-negative-950/20 p-3">
      <p className="mb-2 text-copy-14-strong text-negative">{status === RunStatuses.partial ? 'Partial results' : 'Run failed'}</p>
      {/* Two models on one connection can fail the same way. */}
      {[...new Set(remedies)].map(remedy => <p key={remedy} className="mb-2 text-copy-14 text-primary">{remedy}</p>)}
      <pre className="max-h-48 overflow-y-auto whitespace-pre-wrap break-words text-copy-13-mono text-negative">{formatErrorLog(error)}</pre>
    </div>
  )
}
