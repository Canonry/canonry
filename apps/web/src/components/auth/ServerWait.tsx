import { useEffect, useState } from 'react'
import { backoffDelayMs, isRetryableHttpError, retryAfterDelayMs } from '@canonry/canonry-contracts'

import { ApiError } from '../../api.js'
import { Button } from '../ui/button.js'
import { CardContent, CardHeader } from '../ui/card.js'

/** Waits up to this long pass without a word, so a short interruption shows nothing but "Connecting". */
const QUIET_WAIT_MS = 2_000
const SHORTEST_WAIT_MS = 1_000
/** The gate's own pauses grow up to this one. */
const LONGEST_BACKOFF_MS = 30_000
/** No pause is longer, also when the server asks for more. */
const LONGEST_WAIT_MS = 60_000

/** The server could not say who is signed in, so the gate asks again at `nextTryAt`. */
export interface ServerWait {
  /** It gets too many requests, and is not down. */
  busy: boolean
  /** How often in a row it has not answered. */
  failures: number
  nextTryAt: number
  /** The wait is long enough to say something about it. */
  shown: boolean
}

/**
 * True when a failed read says nothing about who is signed in: too many
 * requests, a failure of the server's own, or no connection. Such a read is
 * asked again. Only an answer may lead to a sign-in or setup form.
 */
export function isWithoutAnswer(error: unknown): boolean {
  return !(error instanceof ApiError) || isRetryableHttpError({ status: error.statusCode })
}

/** The next wait: as long as the server asked for, else 1, 2, 4 and so on up to 30 seconds. */
export function nextServerWait(previous: ServerWait | null, error: unknown, now: number): ServerWait {
  const failures = (previous?.failures ?? 0) + 1
  const pause = retryAfterDelayMs(error, now)
    ?? backoffDelayMs(failures - 1, { jitter: false, maxDelayMs: LONGEST_BACKOFF_MS })
  const delayMs = Math.min(LONGEST_WAIT_MS, Math.max(SHORTEST_WAIT_MS, pause))
  return {
    busy: error instanceof ApiError && error.statusCode === 429,
    failures,
    nextTryAt: now + delayMs,
    shown: previous?.shown === true || delayMs > QUIET_WAIT_MS,
  }
}

function useSecondsUntil(time: number): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 1_000)
    return () => clearInterval(timer)
  }, [time])
  return Math.max(0, Math.ceil((time - now) / 1_000))
}

export function ServerWaitCard({ wait, onTryNow }: { wait: ServerWait; onTryNow: () => void }) {
  const seconds = useSecondsUntil(wait.nextTryAt)
  return (
    <>
      <CardHeader role="status">
        <h1 className="text-heading-24 text-primary">{wait.busy ? 'Canonry is busy' : 'Canonry is not answering'}</h1>
        <p className="supporting-copy">
          {wait.busy
            ? 'Too many pages were opened in a short time. This page opens by itself.'
            : 'The server may be restarting, or the connection may be down. This page opens by itself.'}
        </p>
      </CardHeader>
      <CardContent className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <Button type="button" disabled={seconds === 0} onClick={onTryNow}>Try again</Button>
        <p className="supporting-copy tabular-nums">
          {seconds === 0 ? 'Trying again…' : `Next try in ${seconds} ${seconds === 1 ? 'second' : 'seconds'}`}
        </p>
      </CardContent>
    </>
  )
}
