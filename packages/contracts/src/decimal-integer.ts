import { z } from 'zod'

/** Check the text before conversion so a fraction cannot round to a valid ID. */
export function parseDecimalInteger(raw: unknown): number | null {
  if (typeof raw !== 'string') return null
  const decimal = raw.trim()
  const parsed = Number(decimal)
  return /^[+-]?\d+$/.test(decimal) && Number.isSafeInteger(parsed) ? parsed : null
}

/** Keep missing and non-string inputs intact for the owning schema to validate. */
export function integerInput(value: unknown): unknown {
  return typeof value === 'string' ? parseDecimalInteger(value) : value
}

/** Query strings and typed callers share one set of numeric constraints. */
export function integerParameter<T extends z.ZodNumber | z.ZodDefault<z.ZodNumber>>(bounds: T) {
  return z.preprocess(integerInput, bounds)
}
