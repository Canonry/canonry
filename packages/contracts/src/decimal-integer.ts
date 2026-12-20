/** Check the text before conversion so a fraction cannot round to a valid ID. */
export function parseDecimalInteger(raw: string): number | null {
  const decimal = raw.trim()
  const parsed = Number(decimal)
  return /^[+-]?\d+$/.test(decimal) && Number.isSafeInteger(parsed) ? parsed : null
}
