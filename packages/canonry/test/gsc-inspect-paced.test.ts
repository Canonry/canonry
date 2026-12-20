import { describe, it, expect } from 'vitest'
import type { GscUrlInspectionResult } from '@canonry/canonry-integration-google'
import {
  inspectUrlsPaced,
  isRetryableGscInspectError,
  INSPECT_MAX_RETRIES,
  INSPECT_FAILFAST_THRESHOLD,
  INSPECT_BASE_DELAY_MS,
  INSPECT_MAX_CONCURRENCY,
  INSPECT_SWEEP_MAX_URLS,
  INSPECT_DAILY_QUOTA,
  type PacedInspectDeps,
} from '../src/gsc-inspect-paced.js'

/** A throwable carrying a numeric `.status`, like `GoogleApiError`. */
function statusErr(status: number): Error & { status: number } {
  const e = new Error(`status ${status}`) as Error & { status: number }
  e.status = status
  return e
}

const FAKE_RESULT = {} as GscUrlInspectionResult

/** Deterministic, instant deps: no real sleeping, no jitter. */
let gateSeq = 0
function fastDeps(extra: Partial<PacedInspectDeps> = {}): PacedInspectDeps & { sleeps: number[] } {
  const sleeps: number[] = []
  return {
    sleeps,
    // A key unique per call, so these tests measure ONE sweep's pacing without
    // queueing behind a sibling test's gate. Cross-sweep behaviour is covered
    // in inspect-rate-gate.test.ts, which shares a key on purpose.
    rateGateKey: `test-gate-${gateSeq++}`,
    jitter: () => 0,
    sleep: async (ms: number) => {
      sleeps.push(ms)
    },
    ...extra,
  }
}

function urls(n: number): string[] {
  return Array.from({ length: n }, (_, i) => `https://example.com/p${i}`)
}

describe('isRetryableGscInspectError', () => {
  it('retries the endpoint quota-as-403 response', () => {
    expect(isRetryableGscInspectError(statusErr(403))).toBe(true)
  })

  it('retries 429 and 5xx', () => {
    expect(isRetryableGscInspectError(statusErr(429))).toBe(true)
    expect(isRetryableGscInspectError(statusErr(500))).toBe(true)
    expect(isRetryableGscInspectError(statusErr(503))).toBe(true)
  })

  it('does not retry auth (401) or bad-request (400)', () => {
    expect(isRetryableGscInspectError(statusErr(401))).toBe(false)
    expect(isRetryableGscInspectError(statusErr(400))).toBe(false)
    expect(isRetryableGscInspectError(statusErr(404))).toBe(false)
  })

  it('retries network-shaped errors with no status', () => {
    expect(isRetryableGscInspectError(new Error('fetch failed'))).toBe(true)
  })
})

describe('inspectUrlsPaced', () => {
  it('inspects every URL and paces between (not after the last) call', async () => {
    const seen: Array<{ url: string; index: number }> = []
    const deps = fastDeps()
    let calls = 0

    const outcome = await inspectUrlsPaced(
      urls(3),
      {
        inspectOne: async () => {
          calls++
          return FAKE_RESULT
        },
        onResult: (url, _result, index) => seen.push({ url, index }),
        onError: () => {
          throw new Error('should not error')
        },
      },
      deps,
    )

    expect(calls).toBe(3)
    expect(outcome).toEqual({ inspected: 3, errors: 0, aborted: false })
    expect(seen).toEqual([
      { url: 'https://example.com/p0', index: 0 },
      { url: 'https://example.com/p1', index: 1 },
      { url: 'https://example.com/p2', index: 2 },
    ])
    // One pacing sleep per REQUEST, including the first, and never after the
    // final URL. The first request used to be exempt, which was harmless while
    // each call owned its gate — but under a shared gate (`rateGateKey`) that
    // exemption let every concurrent sweep fire one ungated request the instant
    // it started, which is the burst the gate exists to stop.
    expect(deps.sleeps).toEqual([INSPECT_BASE_DELAY_MS, INSPECT_BASE_DELAY_MS, INSPECT_BASE_DELAY_MS])
  })

  it('retries a transient 403 then records the eventual success', async () => {
    let calls = 0
    let errored = false

    const outcome = await inspectUrlsPaced(
      urls(1),
      {
        inspectOne: async () => {
          calls++
          if (calls === 1) throw statusErr(403)
          return FAKE_RESULT
        },
        onResult: () => {},
        onError: () => {
          errored = true
        },
      },
      fastDeps(),
    )

    expect(calls).toBe(2)
    expect(errored).toBe(false)
    expect(outcome).toEqual({ inspected: 1, errors: 0, aborted: false })
  })

  it('gives up after the retry budget on a persistent rate response', async () => {
    let calls = 0

    const outcome = await inspectUrlsPaced(
      urls(1),
      {
        inspectOne: async () => {
          calls++
          throw statusErr(429)
        },
        onResult: () => {
          throw new Error('should not succeed')
        },
        onError: () => {},
      },
      fastDeps(),
    )

    // initial attempt + INSPECT_MAX_RETRIES
    expect(calls).toBe(INSPECT_MAX_RETRIES + 1)
    expect(outcome).toEqual({ inspected: 0, errors: 1, aborted: false })
  })

  it('trips the circuit breaker after consecutive rate failures and stops early', async () => {
    const attempted = new Set<string>()

    const outcome = await inspectUrlsPaced(
      urls(10),
      {
        inspectOne: async (url) => {
          attempted.add(url)
          throw statusErr(403)
        },
        onResult: () => {},
        onError: () => {},
      },
      fastDeps({ concurrency: 1 }),
    )

    expect(outcome.aborted).toBe(true)
    expect(outcome.errors).toBe(INSPECT_FAILFAST_THRESHOLD)
    expect(outcome.inspected).toBe(0)
    // Stopped at the threshold — the remaining URLs were never touched.
    expect(attempted.size).toBe(INSPECT_FAILFAST_THRESHOLD)
  })

  it('resets the breaker on success so scattered failures do not abort', async () => {
    // 4 fail, 1 success, 4 fail — max run of consecutive failures is 4 (< threshold of 5).
    //
    // Pinned to one worker: the breaker counts failures consecutive in
    // COMPLETION order, and with several in flight a success can land before
    // failures that started earlier, so the run length is not a property of the
    // input any more. Concurrent breaker behaviour is covered separately below.
    const outcome = await inspectUrlsPaced(
      urls(9),
      {
        inspectOne: async (url) => {
          if (url === 'https://example.com/p4') return FAKE_RESULT
          throw statusErr(403)
        },
        onResult: () => {},
        onError: () => {},
      },
      fastDeps({ concurrency: 1 }),
    )

    expect(outcome.aborted).toBe(false)
    expect(outcome.inspected).toBe(1)
    expect(outcome.errors).toBe(8)
  })

  it('does not let non-retryable per-URL errors trip the breaker', async () => {
    let calls = 0

    const outcome = await inspectUrlsPaced(
      urls(6),
      {
        inspectOne: async () => {
          calls++
          throw statusErr(400) // bad URL — a data issue, not a quota/auth signal
        },
        onResult: () => {},
        onError: () => {},
      },
      fastDeps(),
    )

    expect(outcome.aborted).toBe(false)
    expect(outcome.errors).toBe(6)
    // No retries on a non-retryable status: exactly one call per URL.
    expect(calls).toBe(6)
  })
})

/**
 * Concurrency was added because the loop was serial, not because the rate limit
 * required it: Google documents 600 QPM per site and the pacing allows 60, but
 * running one call at a time meant throughput was bounded by Google's ~6.3s
 * per-call latency instead — about 9.5 QPM.
 */
describe('inspectUrlsPaced concurrency', () => {
  it('never exceeds the configured number in flight', async () => {
    let inFlight = 0
    let peak = 0
    await inspectUrlsPaced(
      urls(20),
      {
        inspectOne: async () => {
          inFlight++
          peak = Math.max(peak, inFlight)
          await Promise.resolve()
          inFlight--
          return FAKE_RESULT
        },
        onResult: () => {},
        onError: () => {},
      },
      fastDeps({ concurrency: 4 }),
    )

    expect(peak).toBeLessThanOrEqual(4)
  })

  it('keeps the request rate identical to the serial loop', async () => {
    // The whole safety argument: workers take start slots from one shared
    // clock, so N URLs cost N-1 spacings no matter how many run at once.
    const serial = fastDeps({ concurrency: 1 })
    await inspectUrlsPaced(urls(8), { inspectOne: async () => FAKE_RESULT, onResult: () => {}, onError: () => {} }, serial)

    const parallel = fastDeps({ concurrency: 5 })
    await inspectUrlsPaced(urls(8), { inspectOne: async () => FAKE_RESULT, onResult: () => {}, onError: () => {} }, parallel)

    expect(parallel.sleeps).toEqual(serial.sleeps)
    expect(parallel.sleeps).toHaveLength(8)
  })

  it('does not burst the opening batch', async () => {
    // An earlier version skipped the gate for the first `concurrency` requests,
    // which fired 5 at once before any pacing applied.
    const deps = fastDeps({ concurrency: 5 })
    await inspectUrlsPaced(urls(5), { inspectOne: async () => FAKE_RESULT, onResult: () => {}, onError: () => {} }, deps)

    expect(deps.sleeps).toHaveLength(5)
  })

  it('inspects every URL exactly once and reports each original index', async () => {
    const seen: Array<{ url: string; index: number }> = []
    const outcome = await inspectUrlsPaced(
      urls(12),
      {
        inspectOne: async () => FAKE_RESULT,
        onResult: (url, _r, index) => { seen.push({ url, index }) },
        onError: () => {},
      },
      fastDeps({ concurrency: 5 }),
    )

    expect(outcome.inspected).toBe(12)
    expect(new Set(seen.map((s) => s.url)).size).toBe(12)
    // Results may arrive out of order, but each carries its own index.
    for (const { url, index } of seen) expect(url).toBe(`https://example.com/p${index}`)
  })

  it('still trips the breaker when the whole property is failing', async () => {
    const outcome = await inspectUrlsPaced(
      urls(50),
      { inspectOne: async () => { throw statusErr(403) }, onResult: () => {}, onError: () => {} },
      fastDeps({ concurrency: 5 }),
    )

    expect(outcome.aborted).toBe(true)
    // Stopped early rather than burning the daily quota on all 50.
    expect(outcome.errors).toBeLessThan(50)
  })
})

describe('inspectUrlsPaced after the sweep stops', () => {
  const page = (i: number) => `https://example.com/p${i}`
  /** Let every pending continuation run. */
  const settle = async () => {
    for (let i = 0; i < 10; i++) await new Promise((resolve) => setImmediate(resolve))
  }
  /** The call's result, or `pending` if it has not settled once every pending continuation has run. */
  const settledOrPending = async (call: Promise<unknown>) =>
    Promise.race([call.then((outcome) => outcome, (err: unknown) => err), settle().then(() => 'pending')])
  /** A sleep the test releases by hand, so it can hold a worker at a rate slot or a retry backoff. */
  function heldSleep() {
    const waits: Array<{ ms: number; release: () => void }> = []
    return {
      waits,
      sleep: (ms: number) => new Promise<void>((resolve) => {
        waits.push({ ms, release: resolve })
      }),
      /** Release every wait in the order it started, the ones that start meanwhile included. */
      async releaseAll() {
        for (let i = 0; i < waits.length; i++) {
          waits[i]!.release()
          await settle()
        }
      },
    }
  }

  it('stops every worker once onError throws, and rejects with its error after the requests in flight are answered', async () => {
    const clock = heldSleep()
    const answers = { p0: Promise.withResolvers<GscUrlInspectionResult>(), p1: Promise.withResolvers<GscUrlInspectionResult>() }
    const requested: string[] = []
    const delivered: string[] = []
    const refused: string[] = []
    let waitsAtStop = -1
    const call = inspectUrlsPaced(
      urls(8),
      {
        inspectOne: async (url) => {
          requested.push(url)
          if (url === page(0)) return answers.p0.promise
          if (url === page(1)) return answers.p1.promise
          throw statusErr(404)
        },
        onResult: (url) => {
          delivered.push(url)
        },
        onError: (url) => {
          refused.push(url)
          if (waitsAtStop < 0) waitsAtStop = clock.waits.length
          throw new Error(`refused ${url}`)
        },
      },
      fastDeps({ concurrency: 5, sleep: clock.sleep }),
    )

    // Five workers queue for slots. p0 and p1 go out and stay in flight; p2
    // fails, and its onError throws. Of the slots left, one is being waited out
    // and one is still queued.
    await settle()
    for (const slot of [0, 1, 2]) {
      clock.waits[slot]!.release()
      await settle()
    }
    expect(requested).toEqual([page(0), page(1), page(2)])
    expect(refused).toEqual([page(2)])
    expect(await settledOrPending(call)).toBe('pending')

    // A failure in flight is handled but not retried, though a 429 is retryable.
    answers.p1.reject(statusErr(429))
    expect(await settledOrPending(call)).toBe('pending')
    expect(refused).toEqual([page(2), page(1)])

    // Once the last answer is in, the call rejects with the first error onError
    // threw. The workers still waiting for a slot left at the stop.
    answers.p0.resolve(FAKE_RESULT)
    expect(await settledOrPending(call)).toEqual(new Error(`refused ${page(2)}`))
    expect(delivered).toEqual([page(0)])
    expect(requested).toEqual([page(0), page(1), page(2)])

    // The slots they reserved cost nothing: no wait starts after the stop.
    await clock.releaseAll()
    expect(clock.waits).toHaveLength(waitsAtStop)
  })

  it.each(['onError throws', 'abortOnError matches', 'the breaker trips'] as const)('ends a retry backoff at once when %s, and retries nothing after the stop', async (cause) => {
    const waits: number[] = []
    let releaseBackoff: (() => void) | undefined
    const othersAnswer = Promise.withResolvers<void>()
    const requested: string[] = []
    const failed: string[] = []
    const refusal = new Error('the run was cancelled')
    const accountLimit = statusErr(418)
    const call = inspectUrlsPaced(
      urls(8),
      {
        inspectOne: async (url) => {
          requested.push(url)
          if (url === page(0)) throw statusErr(429)
          await othersAnswer.promise
          if (cause === 'abortOnError matches') throw accountLimit
          throw statusErr(cause === 'the breaker trips' ? 429 : 404)
        },
        onResult: () => {},
        onError: (url) => {
          failed.push(url)
          if (cause === 'onError throws') throw refusal
        },
      },
      fastDeps({
        concurrency: 2,
        abortOnError: (err) => err === accountLimit,
        // Every wait passes at once except p0's backoff, the first one.
        sleep: (ms) => {
          waits.push(ms)
          if (ms === INSPECT_BASE_DELAY_MS || releaseBackoff) return Promise.resolve()
          return new Promise<void>((resolve) => {
            releaseBackoff = resolve
          })
        },
      }),
    )

    // p0 is refused with a 429 and waits out its backoff while the other worker
    // fails until the sweep stops.
    await settle()
    expect(releaseBackoff).toBeDefined()
    othersAnswer.resolve()
    const outcome = await settledOrPending(call)
    if (cause === 'onError throws') expect(outcome).toBe(refusal)
    else if (cause === 'abortOnError matches') expect(outcome).toEqual({ inspected: 0, errors: 1, aborted: true, abortError: accountLimit })
    else expect(outcome).toEqual({ inspected: 0, errors: INSPECT_FAILFAST_THRESHOLD, aborted: true, abortError: statusErr(429) })
    // p0 is not counted, and no later p0 attempt starts or waits.
    const waitsAtStop = waits.length
    releaseBackoff!()
    await settle()
    expect(requested.filter((url) => url === page(0))).toEqual([page(0)])
    expect(failed).not.toContain(page(0))
    expect(waits).toHaveLength(waitsAtStop)
  })

  // onError's throw stops the sweep in its own tick. A sibling whose rate slot
  // comes due in the same few ticks must not start a request before the throw
  // reaches the pool. The test tries every offset between the two events, so
  // it does not depend on how many ticks the gate takes to hand over a slot.
  it('starts no request after onError throws, whatever tick a sibling\'s rate slot comes due in', async () => {
    // Offsets at which a request started after the throw, at which the
    // sibling's request went out before it, and at which it never went out.
    const late: number[] = []
    const early: number[] = []
    const never: number[] = []
    for (let offset = -12; offset <= 24; offset++) {
      const clock = heldSleep()
      const failure = Promise.withResolvers<GscUrlInspectionResult>()
      const refusal = new Error('refused')
      const events: string[] = []
      const call = inspectUrlsPaced(
        urls(4),
        {
          inspectOne: (url) => {
            events.push(`request ${url}`)
            return url === page(0) ? failure.promise : Promise.resolve(FAKE_RESULT)
          },
          onResult: () => {},
          onError: () => {
            events.push('onError threw')
            throw refusal
          },
        },
        fastDeps({ concurrency: 2, sleep: clock.sleep }),
      )
      const outcome = call.catch((err: unknown) => err)
      // The first worker's request is in flight, and the second worker waits for its slot.
      await settle()
      clock.waits[0]!.release()
      await settle()
      expect(events).toEqual([`request ${page(0)}`])
      expect(clock.waits).toHaveLength(2)

      // A positive offset releases the slot that many ticks before the request
      // fails; a negative one releases it after.
      const releaseSlot = () => clock.waits[1]!.release()
      const failRequest = () => failure.reject(statusErr(404))
      ;(offset >= 0 ? releaseSlot : failRequest)()
      for (let tick = 0; tick < Math.abs(offset); tick++) await Promise.resolve()
      ;(offset >= 0 ? failRequest : releaseSlot)()
      await clock.releaseAll()

      expect(await outcome).toBe(refusal)
      const threw = events.indexOf('onError threw')
      if (events.slice(threw + 1).some((event) => event.startsWith('request'))) late.push(offset)
      const sibling = events.indexOf(`request ${page(1)}`)
      if (sibling < 0) never.push(offset)
      else if (sibling < threw) early.push(offset)
    }
    expect(late).toEqual([])
    // The offsets reach both sides of the race, so they cross the tick where
    // the throw and the sibling's slot meet, however many ticks that takes.
    expect(early).not.toEqual([])
    expect(never).not.toEqual([])
  })

  it('ends a retry\'s wait for its rate slot at once when onError throws, and starts no request after it', async () => {
    const clock = heldSleep()
    const p1Answer = Promise.withResolvers<void>()
    const requested: string[] = []
    const refusal = new Error('the run was cancelled')
    const call = inspectUrlsPaced(
      urls(4),
      {
        inspectOne: async (url) => {
          requested.push(url)
          if (url === page(0)) throw statusErr(429)
          await p1Answer.promise
          throw statusErr(404)
        },
        onResult: () => {},
        onError: () => {
          throw refusal
        },
      },
      fastDeps({ concurrency: 2, sleep: clock.sleep }),
    )
    // With no pacing jitter a slot waits exactly the spacing; a backoff draws below it.
    const slots = () => clock.waits.filter((wait) => wait.ms === INSPECT_BASE_DELAY_MS)

    // p0 is refused with a 429 and backs off; p1 goes out and waits for its answer.
    await settle()
    slots()[0]!.release()
    await settle()
    slots()[1]!.release()
    await settle()
    // p0's backoff ends, and its retry waits for a slot.
    clock.waits.find((wait) => wait.ms !== INSPECT_BASE_DELAY_MS)!.release()
    await settle()
    expect(requested).toEqual([page(0), page(1)])
    expect(slots()).toHaveLength(3)

    // p1 fails and onError throws. The retry leaves its slot, still held, at once.
    p1Answer.resolve()
    expect(await settledOrPending(call)).toBe(refusal)
    await clock.releaseAll()
    expect(requested).toEqual([page(0), page(1)])
    expect(clock.waits).toHaveLength(4)
  })

  it.each([
    { cause: 'the breaker trips', trip: 'inspect.circuit-break', lateStatus: 503, errors: INSPECT_FAILFAST_THRESHOLD + 1 },
    { cause: 'abortOnError matches', trip: 'inspect.account-paused', lateStatus: 418, errors: 2 },
  ] as const)('keeps the error that stopped the sweep when $cause, though a request in flight fails after it', async ({ cause, trip, lateStatus, errors }) => {
    const inFlight = Promise.withResolvers<GscUrlInspectionResult>()
    const tripped = Promise.withResolvers<void>()
    const stopping = statusErr(cause === 'the breaker trips' ? 429 : 418)
    const late = Object.assign(statusErr(lateStatus), { message: `late ${lateStatus}` })
    const failed: string[] = []
    const logged: string[] = []
    const call = inspectUrlsPaced(
      urls(8),
      {
        inspectOne: async (url) => {
          if (url === page(0)) return inFlight.promise
          // The other worker fails p1 onwards. The failure that stops the sweep
          // is p1's, or the one that brings the run of 429s to the threshold.
          if (url === page(cause === 'the breaker trips' ? INSPECT_FAILFAST_THRESHOLD : 1)) throw stopping
          throw statusErr(429)
        },
        onResult: () => {},
        onError: (url) => {
          failed.push(url)
        },
      },
      fastDeps({
        concurrency: 2,
        abortOnError: (err) => err != null && typeof err === 'object' && 'status' in err && err.status === 418,
        log: {
          info: () => {},
          error: (action) => {
            logged.push(action)
            if (action === trip) tripped.resolve()
          },
        },
      }),
    )

    // p0 stays in flight until the sweep has stopped, then fails in a way that
    // would stop it too: a retryable 503 or another exhausted account.
    await tripped.promise
    inFlight.reject(late)
    const outcome = await call

    // The late failure is counted and reaches onError, but the sweep reports the
    // error that stopped it, and logs the stop once.
    expect(outcome).toEqual({ inspected: 0, errors, aborted: true, abortError: stopping })
    expect(outcome.abortError).toBe(stopping)
    expect(failed.at(-1)).toBe(page(0))
    expect(failed).toHaveLength(errors)
    expect(logged.filter((action) => action === trip)).toEqual([trip])
  })

  it('trips nothing for a failure that lands after onError refused the sweep', async () => {
    const inFlight = Promise.withResolvers<GscUrlInspectionResult>()
    const refusing = Promise.withResolvers<void>()
    const refusal = new Error('the run was cancelled')
    const failed: string[] = []
    const logged: string[] = []
    const call = inspectUrlsPaced(
      urls(4),
      {
        inspectOne: async (url) => {
          if (url === page(0)) return inFlight.promise
          throw statusErr(404)
        },
        onResult: () => {},
        // Refuses the sweep at p1's failure, and records any other.
        onError: (url) => {
          failed.push(url)
          if (url !== page(1)) return
          refusing.resolve()
          throw refusal
        },
      },
      fastDeps({
        concurrency: 2,
        abortOnError: (err) => err != null && typeof err === 'object' && 'status' in err && err.status === 418,
        log: {
          info: () => {},
          error: (action) => {
            logged.push(action)
          },
        },
      }),
    )

    // Once the refusal has stopped the sweep, p0 fails with an exhausted account.
    await refusing.promise
    await settle()
    inFlight.reject(statusErr(418))

    // The failure reaches onError, but pauses no account, and the call still
    // rejects with the refusal.
    await expect(call).rejects.toBe(refusal)
    expect(failed).toEqual([page(1), page(0)])
    expect(logged).toEqual([])
  })
})

describe('sweep budget', () => {
  it('caps a sweep below the daily quota, leaving room for other consumers', () => {
    // A sweep is not the only draw on the 2000/day: scheduled refreshes, a
    // second sweep, and manual inspections share it.
    expect(INSPECT_SWEEP_MAX_URLS).toBeLessThan(INSPECT_DAILY_QUOTA)
    expect(INSPECT_DAILY_QUOTA).toBe(2000)
  })

  it('is small enough that a full sweep finishes in a working session', () => {
    // At ~7.1s serial the cap would be ~3 hours; at concurrency 5 it is ~30 min.
    const serialHours = (INSPECT_SWEEP_MAX_URLS * 7.1) / 3600
    const concurrentHours = serialHours / INSPECT_MAX_CONCURRENCY
    expect(concurrentHours).toBeLessThan(1)
  })
})
