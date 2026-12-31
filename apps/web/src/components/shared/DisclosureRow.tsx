import type { ReactNode } from 'react'
import { ChevronRight } from 'lucide-react'

/** One quiet line with a chevron that opens what most people can leave closed. */
export function DisclosureRow({ summary, startOpen = false, children }: { summary: string; startOpen?: boolean; children: ReactNode }) {
  return (
    <details className="group" open={startOpen || undefined}>
      <summary className="inline-flex cursor-pointer list-none items-center gap-1.5 rounded-sm py-1 text-label-14 text-secondary hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mono-400 pointer-coarse:min-h-11 [&::-webkit-details-marker]:hidden">
        <ChevronRight className="size-4 transition-transform group-open:rotate-90 motion-reduce:transition-none" aria-hidden="true" />
        {summary}
      </summary>
      <div className="mb-2 mt-2">{children}</div>
    </details>
  )
}
