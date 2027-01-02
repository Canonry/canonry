import type { MergedAnswerSources } from '../../view-models.js'
import { safeExternalUrl } from '../../lib/safe-url.js'

/** Show the recorded destination even when the provider supplies a title. */
export function SourceLink({ url, title }: { url: string; title?: string | null }) {
  const safeUrl = safeExternalUrl(url)
  const href = safeUrl && /^https?:\/\//i.test(safeUrl) ? safeUrl : null
  return (
    <span className="block min-w-0 text-label-14 [overflow-wrap:anywhere]">
      {title && title !== url ? <><span className="mb-1 block text-label-14-strong text-heading">{title}</span>{' '}</> : null}
      {href ? (
        <a href={href} target="_blank" rel="noopener noreferrer" className="text-link underline underline-offset-2 hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mono-400">
          {url}
        </a>
      ) : <span className="text-secondary">{url}</span>}
    </span>
  )
}

export function MergedSources({ answers }: { answers?: MergedAnswerSources[] }) {
  return answers?.map(answer => (
    <div className="min-w-0 space-y-2 text-label-14 text-secondary" key={answer.snapshotId}>
      <p className="text-copy-13-strong">Sources from another answer to this merged query</p>
      {answer.domains.length > 0 && <p className="[overflow-wrap:anywhere]">{answer.domains.join(', ')}</p>}
      {answer.links.map(link => <SourceLink key={link.uri} url={link.uri} title={link.title} />)}
    </div>
  )) ?? null
}
