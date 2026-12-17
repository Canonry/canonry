import { Suspense, useEffect, useRef, useState } from 'react'
import { lazyRouteComponent } from '@tanstack/react-router'
import { Plus } from 'lucide-react'

import { TrafficSourceStatuses, type CloudRunTrafficSetup } from '@canonry/canonry-contracts'

import { isEmbed, isPublicDemo } from '../../api.js'
import { Button } from '../ui/button.js'
import { Card } from '../ui/card.js'
import { ToneBadge } from '../shared/ToneBadge.js'
import { TrafficSourceTable, trafficTimeAgo } from '../server-traffic/TrafficSourceTable.js'
import { ConnectSourceDrawer } from '../server-traffic/ConnectSourceDrawer.js'
import { useAccount } from '../../contexts/account-context.js'
import { toneFromTrafficSourceStatus, useServerTrafficSources, useServerTrafficStatus } from '../../queries/server-traffic.js'

const TrafficSourceDetail = lazyRouteComponent(() => import('../../pages/TrafficSourceDetailPage.js'), 'TrafficSourceDetail')

type ServerTrafficProps = { projectName: string } & (
  | { view: 'sources' }
  | { view: 'project'; sourceId?: string; initialCloudRunTarget?: CloudRunTrafficSetup; onSelectSource: (id: string) => void }
)

export function ServerTrafficSection(props: ServerTrafficProps) {
  const { projectName } = props
  const { canWrite } = useAccount()
  const canConnect = canWrite && !isEmbed() && !isPublicDemo()
  const initialCloudRunTarget = props.view === 'project' ? props.initialCloudRunTarget : undefined
  const [connectOpen, setConnectOpen] = useState<boolean | undefined>(initialCloudRunTarget ? true : undefined)
  const connectOpener = useRef<HTMLButtonElement | null>(null)
  const projectSources = useServerTrafficSources(props.view === 'project' ? projectName : null)
  const status = useServerTrafficStatus(props.view === 'sources' ? projectName : null)
  const sourcesQuery = props.view === 'project' ? projectSources : status
  const sources = sourcesQuery.data?.sources
  const needsSetup = props.view === 'project' && canConnect && sourcesQuery.isSuccess && !sourcesQuery.isFetching && sources?.length === 0
  useEffect(() => {
    if (needsSetup) setConnectOpen(previous => previous ?? true)
  }, [needsSetup])

  const connectButton = canConnect && (
    <Button ref={connectOpener} type="button" variant="outline" size="sm" onClick={() => setConnectOpen(true)}>
      <Plus className="size-3.5" /> Connect a source
    </Button>
  )
  const activeSource = props.view === 'project' && sources
    ? sources.find(source => source.id === props.sourceId)
      ?? sources.find(source => source.status === TrafficSourceStatuses.connected)
      ?? sources[0]
    : undefined

  return (
    <section aria-label="Server traffic">
      {props.view === 'sources' && canConnect && <div className="mb-3 flex justify-end">{connectButton}</div>}
      {sourcesQuery.isError && (props.view === 'sources' || !sources?.length) ? (
        <div role="alert" className="flex items-center gap-3">
          <p className="text-copy-14 text-negative">Could not load traffic sources.</p>
          <Button variant="outline" size="sm" onClick={() => { void sourcesQuery.refetch() }}>Retry</Button>
        </div>
      ) : !sources || (props.view === 'project' && !sources.length && sourcesQuery.isFetching && connectOpen === undefined) ? (
        <p role="status" className="text-copy-14 text-secondary">Loading sources…</p>
      ) : sources.length === 0 ? (
        <Card className="flex flex-col items-center gap-3 p-8 text-center">
          <p className="text-copy-14 text-neutral">No traffic sources connected for {projectName}.</p>
          {props.view === 'project' && connectButton}
        </Card>
      ) : props.view === 'project' && activeSource ? (
        <>
          <div className="page-header">
            <div className="page-header-left">
              {sources.length > 1 ? (
                <label className="flex flex-wrap items-center gap-2 text-label-14-strong text-secondary">
                  Source
                  <select
                    className="h-9 min-w-0 max-w-full rounded-md border border-base bg-bg px-2 text-label-14 text-heading pointer-coarse:min-h-11"
                    value={activeSource.id}
                    onChange={event => props.onSelectSource(event.target.value)}
                  >
                    {sources.map(source => <option key={source.id} value={source.id}>{source.displayName}</option>)}
                  </select>
                </label>
              ) : <h2 className="text-heading-20 text-heading [overflow-wrap:anywhere]">{activeSource.displayName}</h2>}
              <p className="page-subtitle">{activeSource.lastSyncedAt ? `Last synced ${trafficTimeAgo(activeSource.lastSyncedAt)}` : 'Never synced'}</p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <ToneBadge tone={toneFromTrafficSourceStatus(activeSource.status)}>{activeSource.status}</ToneBadge>
              {connectButton}
            </div>
          </div>
          <Suspense fallback={<p role="status" className="text-copy-14 text-secondary">Loading source…</p>}>
            <TrafficSourceDetail key={activeSource.id} projectName={projectName} sourceId={activeSource.id} />
          </Suspense>
        </>
      ) : (
        <TrafficSourceTable projectName={projectName} sources={status.data?.sources ?? []} view="sources" />
      )}

      {canConnect && (
        <ConnectSourceDrawer
          initialCloudRunTarget={initialCloudRunTarget}
          open={connectOpen === true}
          onOpenChange={open => {
            setConnectOpen(open)
            // CLI-based setup can add the first source outside this browser.
            if (!open && props.view === 'project' && sources?.length === 0 && !sourcesQuery.isFetching) void sourcesQuery.refetch()
          }}
          onClosed={() => connectOpener.current?.focus()}
          onSourceConnected={props.view === 'project' ? props.onSelectSource : undefined}
          projectName={projectName}
        />
      )}
    </section>
  )
}
