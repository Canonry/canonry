import type { ReactNode } from 'react'

/** Says which reads failed and offers to read them again. */
export function FailedReads({ children, reads }: {
  children: ReactNode
  reads: readonly { refetch: () => unknown }[]
}) {
  return (
    <div role="alert" className="mb-8 flex flex-wrap items-center gap-3 border-y border-(--line-row) py-4 text-copy-15 text-primary">
      <span>{children}</span>
      <button
        type="button"
        onClick={() => { for (const read of reads) void read.refetch() }}
        className="inline-flex h-10 items-center rounded-lg border border-(--line-control) px-4 text-copy-15-strong text-primary transition-colors hover:bg-(--picked) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you) pointer-coarse:min-h-11"
      >
        Try again
      </button>
    </div>
  )
}
