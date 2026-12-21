import assert from 'node:assert/strict'
import { cronFields } from '../../packages/api-routes/src/cron-fields.ts'
import { verifyLanguage } from './language.mjs'

// Compare each complete production item language with explicit calendar
// values. List splitting and scheduler feasibility remain runtime checks.
export function cronLanguages() {
  const range = (from, to, padded = false) => '(?:' + Array.from({ length: to - from + 1 }, (_, i) =>
    String(from + i).padStart(padded ? 2 : 1, '0')).join('|') + ')'
  const fields = [
    ['minute', 0, 59],
    ['hour', 0, 23],
    ['dayOfMonth', 1, 31, '(' + range(1, 31) + '|' + range(1, 9, true) + ')(W|w)'],
    ['month', 1, 12],
    ['dayOfWeek', 0, 7, range(0, 7) + '(L|l|#' + range(1, 5) + ')'],
  ]
  assert.deepEqual(cronFields.map(entry => entry.field), fields.map(([field]) => field))
  for (const [i, [field, min, max, extra]] of fields.entries()) {
    const number = '0*' + range(min, max)
    const span = number + '-' + number
    const step = '/[0-9]*[1-9][0-9]*'
    const allowed = [number, '[*]', span, '[*]' + step, span + step]
    if (extra) allowed.push(extra)
    verifyLanguage(field, cronFields[i].pattern, allowed.join('|'))
  }
  return fields.length
}
