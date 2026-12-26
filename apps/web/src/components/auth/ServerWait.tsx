import { useEffect, useState } from 'react'
import { backoffDelayMs, isRetryableHttpError, retryAfterDelayMs } from '@canonry/canonry-contracts'

import { ApiError } from '../../api.js'
import { Button } from '../ui/button.js'
import { CardContent, CardHeader } from '../ui/card.js'

/**
 * This much time passes without a word, so a short interruption shows nothing but "Connecting". It holds
 * the first two pauses, of 1 and 2 seconds, and a little for the requests between them.
 */
const QUIET_MS = 3_500
const SHORTEST_WAIT_MS = 1_000
/** The gate's own pauses grow up to this one. */
const LONGEST_BACKOFF_MS = 30_000
/** No pause is longer, also when the server asks for more. */
const LONGEST_WAIT_MS = 60_000

/** The server could not say who is signed in, so the gate asks again at `nextTryAt`. */
export interface ServerWait {
  /** `busy`: it gets too many requests. `other-page`: something in front of it answered with a page. */
  reason: 'busy' | 'silent' | 'other-page'
  /** How often in a row it has not answered. */
  failures: number
  /** When it did not answer for the first time. */
  since: number
  nextTryAt: number
  /** The wait is long enough to say something about it. */
  shown: boolean
}

const REASON_COPY: Record<ServerWait['reason'], { title: string; text: string }> = {
  busy: {
    title: 'Canonry is busy',
    text: 'Too many pages were opened in a short time. This page opens by itself.',
  },
  silent: {
    title: 'Canonry is not answering',
    text: 'The server may be restarting, or the connection may be down. This page opens by itself.',
  },
  'other-page': {
    title: 'Canonry is not answering',
    text: 'Another page answered in its place, such as a network sign-in or a proxy with a wrong path. This page opens by itself once Canonry answers.',
  },
}

/**
 * True when a failed read says nothing about who is signed in: too many
 * requests, a failure of the server's own, another page in its place, or no
 * connection. Such a read is asked again. Only an answer may lead to a sign-in
 * or setup form.
 */
export function isWithoutAnswer(error: unknown): boolean {
  return !(error instanceof ApiError) || isRetryableHttpError({ status: error.statusCode })
}

/** What a sign-in form says when its request failed: the server's own words, or that none came. */
export function signInFailure(error: unknown): string {
  const answered = error instanceof ApiError && !(error.code === 'UNKNOWN' && isWithoutAnswer(error))
  return answered ? error.message : 'Canonry did not answer. Check your connection, or try again in a moment.'
}

function waitReason(error: unknown): ServerWait['reason'] {
  if (error instanceof ApiError) return error.statusCode === 429 ? 'busy' : 'silent'
  // A page where JSON was due does not parse.
  const unreadable = typeof error === 'object' && error !== null && 'name' in error && error.name === 'SyntaxError'
  return unreadable ? 'other-page' : 'silent'
}

/** The next wait: as long as the server asked for, else 1, 2, 4 and so on up to 30 seconds. */
export function nextServerWait(previous: ServerWait | null, error: unknown, now: number): ServerWait {
  const failures = (previous?.failures ?? 0) + 1
  const pause = retryAfterDelayMs(error, now)
    ?? backoffDelayMs(failures - 1, { jitter: false, maxDelayMs: LONGEST_BACKOFF_MS })
  const nextTryAt = now + Math.min(LONGEST_WAIT_MS, Math.max(SHORTEST_WAIT_MS, pause))
  const since = previous?.since ?? now
  return {
    reason: waitReason(error),
    failures,
    since,
    nextTryAt,
    // Many short pauses are a long wait too. Once shown it stays, also when "Try again" cuts a pause short.
    shown: previous?.shown === true || nextTryAt - since > QUIET_MS,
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
  const { title, text } = REASON_COPY[wait.reason]
  return (
    <>
      <CardHeader role="status">
        <h1 className="text-heading-24 text-primary">{title}</h1>
        <p className="supporting-copy">{text}</p>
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
