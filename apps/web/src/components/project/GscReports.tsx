import { useId, useState, type ReactNode } from 'react'
import { isPublicDemo } from '../../api.js'
import { WorkspaceTabs } from '../shared/WorkspaceTabs.js'
import { GscAiPerformance, GscAiPerformanceTools, gscAiPerformanceLine, useGscAiPerformance } from './GscAiPerformance.js'
import { PageHead } from './page-head.js'

type GscReport = 'performance' | 'ai' | 'coverage' | 'sitemaps' | 'inspections'
type SectionReport = Exclude<GscReport, 'ai'>

/**
 * The Google reports, one at a time. `connection` is this component's key too, so another site, grant or
 * access starts every report afresh.
 */
export function GscReports({ projectName, website, connection, line, connected, canAskGoogle, tools, children }: {
  projectName: string
  website: string | undefined
  /** Names the project, its site and grant, and what the reader may do with them. */
  connection: string
  /** The site and the engine, for the line under the page title. */
  line: readonly ReactNode[]
  connected: boolean
  /** The reader may start reads that Google answers. */
  canAskGoogle: boolean
  /** The period menu of the report on screen, at the end of the row of reports. */
  tools: (report: SectionReport) => ReactNode
  children: (report: SectionReport) => ReactNode
}) {
  const id = useId()
  const [report, setReport] = useState<GscReport>('performance')
  const [aiOpened, setAiOpened] = useState(false)
  const ai = useGscAiPerformance({ projectName, website, connection, canAskGoogle, open: report === 'ai' })
  const reports: [GscReport, string][] = [['performance', 'Performance'], ['ai', 'AI performance'], ['coverage', 'Index coverage']]
  if (!isPublicDemo()) reports.push(['sitemaps', 'Sitemaps'])
  reports.push(['inspections', 'Inspections'])

  function open(next: GscReport) {
    setReport(next)
    if (next !== 'ai') return
    setAiOpened(true)
    ai.start()
  }
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <WorkspaceTabs id={id} label="Google reports" options={reports} value={report} onChange={open} menuOnPhone />
        <div className="flex flex-wrap items-center gap-3">
          {report === 'ai' ? <GscAiPerformanceTools report={ai} /> : tools(report)}
        </div>
      </div>
      <div role="tabpanel" id={`${id}-panel`} aria-labelledby={`${id}-${report}`}>
        {report === 'ai' ? <PageHead line={[...line, ...gscAiPerformanceLine(ai)]} /> : children(report)}
        {aiOpened && <div hidden={report !== 'ai'}><GscAiPerformance connected={connected} report={ai} /></div>}
      </div>
    </>
  )
}
