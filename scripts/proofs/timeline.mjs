import { CitationStates, ComputedTransitions } from '../../packages/contracts/src/run.ts'

const bindings = { CitationStates, ComputedTransitions }
const present = '("cited" in states || "emerging" in states)'
const absent = '("not-cited" in states || "lost" in states)'
const measured = `(${present} || ${absent})`

export const timelineRules = [
  {
    file: 'apps/web/src/components/project/CitationTimeline.tsx',
    name: 'mergedTimelineState',
    bindings,
    ensures: [
      '(outcome === "cited") === ("cited" in states)',
      '(outcome === "emerging") === (!("cited" in states) && "emerging" in states)',
      `(outcome === "not-cited") === (!${present} && ${absent})`,
      `(outcome === "not-measured") === (!${measured} && "not-measured" in states)`,
      `(outcome === "pending") === (!${measured} && !("not-measured" in states))`,
    ],
  },
  {
    file: 'apps/web/src/components/project/EvidenceTable.tsx',
    name: 'measuredSignal',
    bindings,
    ensures: ['outcome === (point.citationState in ["cited", "not-cited", "emerging", "lost"])'],
  },
]
