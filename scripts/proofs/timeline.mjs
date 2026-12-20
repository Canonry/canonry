import { parseSignature } from './translate.mjs'

const present = '("cited" in states || "emerging" in states)'
const absent = '("not-cited" in states || "lost" in states)'
const measured = `(${present} || ${absent})`

export const timelineRules = [
  {
    file: 'apps/web/src/components/project/CitationTimeline.tsx',
    ...parseSignature('mergedTimelineState(states)'),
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
    ...parseSignature('measuredSignal(point)'),
    ensures: ['outcome === (point.citationState in ["cited", "not-cited", "emerging", "lost"])'],
  },
]
