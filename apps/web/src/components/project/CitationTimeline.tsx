import { changedModels, CitationStates, ComputedTransitions, formatModelName } from '@canonry/canonry-contracts'
import type { CitationInsightVm, CitationState, RunHistoryPoint } from '../../view-models.js'
import { CITATION_NOT_MEASURED } from '../../lib/citation-not-measured-copy.js'

export function CitationTimeline({ history, maxDots = 12, signal = 'citations' }: {
  history: RunHistoryPoint[]
  maxDots?: number
  /** Names the signal already projected into each point's citationState. */
  signal?: 'mentions' | 'citations'
}) {
  const dots = history.slice(-maxDots)
  if (dots.length === 0) return <span className="text-label-13 text-secondary">No data</span>

  const signalLabel = signal === 'mentions' ? 'Mention' : 'Citation'
  const stateLabels: Record<string, string> = signal === 'mentions'
    ? { cited: 'mentioned', 'not-cited': 'not mentioned', lost: 'mention lost', emerging: 'new mention', pending: 'mention pending' }
    : { cited: 'cited', 'not-cited': 'not cited', 'not-measured': CITATION_NOT_MEASURED.timeline, lost: 'citation lost', emerging: 'new citation', pending: 'citation pending' }

  const colorMap: Record<string, string> = {
    cited: 'bg-positive-400',
    'not-cited': 'bg-mono-600',
    // Hollow: the run observed nothing about citation, unlike a filled miss.
    'not-measured': 'border border-mono-500 bg-transparent',
    lost: 'bg-negative-400',
    emerging: 'bg-caution-400 ring-1 ring-caution-300/60',
  }
  const shapeMap: Record<string, string> = {
    cited: 'rounded-full',
    'not-cited': 'rounded-sm',
    'not-measured': 'rounded-full',
    lost: 'rotate-45 rounded-[1px]',
    emerging: 'rounded-full',
  }

  const changes = changedModels(history).slice(-maxDots)
  const lastIndex = dots.length - 1
  const firstDate = new Date(dots[0].createdAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
  const lastDate = new Date(dots[lastIndex].createdAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
  const runCountLabel = `${dots.length} ${dots.length === 1 ? 'run' : 'runs'}`
  const modelName = (id: string) => id.includes('/') ? formatModelName(id) : id
  const modelLabels = dots.map(({ model }, i) => {
    if (!model) return null
    const prior = changes[i]
    return prior ? `model changed from ${modelName(prior)} to ${modelName(model)}` : `model ${modelName(model)}`
  })
  const timelineLabel = dots.map((dot, i) => {
    const date = new Date(dot.createdAt).toLocaleDateString()
    const prefix = i === lastIndex ? 'Latest run, ' : ''
    return `${prefix}${date}: ${stateLabels[dot.citationState] ?? dot.citationState}${modelLabels[i] ? ', ' + modelLabels[i] : ''}`
  }).join('; ')

  return (
    <div className="inline-flex w-max items-center gap-2 whitespace-nowrap" role="img" aria-label={`${signalLabel} history across ${runCountLabel}. ${timelineLabel}`}>
      {dots.length > 1 ? <span className="text-label-12 text-secondary shrink-0" aria-hidden="true">{firstDate}</span> : null}
      <div className="flex shrink-0 items-center gap-[3px]" title={runCountLabel} aria-hidden="true">
        {dots.map((d, i) => {
          // The ring means "the model changed on this run", NOT "this is the
          // newest run". Without a separate marker for the latest run, a strip
          // whose model changed mid-history reads as if an older run were the
          // current one. The two markers use different CSS properties
          // (box-shadow vs outline) so a run that is both still shows both.
          const modelChanged = Boolean(changes[i])
          const isLatest = i === lastIndex
          return (
            <span
              key={JSON.stringify([d.runId, d.location ?? null, d.createdAt])}
              className={`h-2.5 w-2.5 shrink-0 ${shapeMap[d.citationState] ?? 'rounded-sm'} ${colorMap[d.citationState] ?? 'bg-mono-700'} ${
                modelChanged ? 'ring-1 ring-caution-300/80 ring-offset-1 ring-offset-bg' : ''
              } ${isLatest ? 'outline outline-1 outline-offset-2 outline-mono-400' : ''}`}
              title={[
                stateLabels[d.citationState] ?? d.citationState,
                new Date(d.createdAt).toLocaleDateString(),
                modelLabels[i],
                isLatest ? 'latest run' : null,
              ].filter(Boolean).join(' · ')}
            />
          )
        })}
      </div>
      <span className="text-label-12 shrink-0 text-secondary" aria-hidden="true">
        {lastDate} <span>latest</span>
      </span>
    </div>
  )
}

/** Pending engines contribute no observation. A provider's loss is a miss
 * for that run, while the change for the query depends on its own history. */
function mergedTimelineState(states: readonly string[]): CitationState {
  if (states.includes(CitationStates.cited)) return CitationStates.cited
  if (states.includes(ComputedTransitions.emerging)) return ComputedTransitions.emerging
  if (states.includes(CitationStates['not-cited']) || states.includes(ComputedTransitions.lost)) return CitationStates['not-cited']
  if (states.includes(CitationStates['not-measured'])) return CitationStates['not-measured']
  return 'pending'
}

/** Aggregate the selected signal from all providers into one timeline. */
export function mergeProviderHistories(items: CitationInsightVm[]): RunHistoryPoint[] {
  // Collect all states + runId per run timestamp across providers.
  const byRun = new Map<string, { states: string[]; runId: string }>()
  for (const item of items) {
    for (const h of item.runHistory) {
      const existing = byRun.get(h.createdAt)
      if (existing) existing.states.push(h.citationState)
      else byRun.set(h.createdAt, { states: [h.citationState], runId: h.runId })
    }
  }
  const sorted = [...byRun.entries()].sort(([a], [b]) => a.localeCompare(b))
  return sorted.map(([createdAt, { states, runId }]) => ({
    runId,
    createdAt,
    citationState: mergedTimelineState(states),
  }))
}
