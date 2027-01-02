import { asRecord } from '@canonry/canonry-contracts'

/**
 * Structured view of an unknown thrown value from an API call.
 *
 * Errors reach components as an `ApiError` (Error subclass carrying
 * `code` + `details`, thrown by the `api.ts` wrappers), a flat response or the raw envelope
 * `{ error: { code, message, details } }` that the generated SDK throws when
 * `throwOnError: true` (the path TanStack Query's `fetchQuery`/hooks take).
 * This normalizes all three so callers can branch on `code` / `details` without
 * caring which path produced the error.
 */
export interface ApiErrorInfo {
  message: string
  code?: string
  details?: Record<string, unknown>
}

/** A raw SDK rejection and a dashboard ApiError must expose the same fields. */
export function extractApiErrorInfo(error: unknown, fallback?: string): ApiErrorInfo {
  const missing = fallback ?? 'Request failed'
  const outer = asRecord(error)
  const inner = error instanceof Error ? undefined : outer?.error
  if (typeof inner === 'string') return { message: inner || missing }
  const nested = asRecord(inner)
  const body = nested ?? outer
  if (typeof error === 'string') return { message: error || missing }
  // Unknown JSON may shadow toString. Only stringify primitive values.
  if (!body && !Array.isArray(error)) return { message: fallback ?? String(error) }
  return {
    message: typeof body?.message === 'string' ? body.message || missing : missing,
    code: typeof body?.code === 'string' ? body.code || undefined : undefined,
    details: asRecord(body?.details) ?? undefined,
  }
}

/**
 * Normalize an unknown thrown value into a human-readable message.
 *
 * Any `Error` (including subclasses such as the API client's `ApiError`)
 * yields its `.message`; the raw `{ error: { message } }` SDK envelope yields
 * its inner message. Unrecognized objects receive a safe fallback.
 */
export function extractErrorMessage(error: unknown): string {
  return extractApiErrorInfo(error).message
}
