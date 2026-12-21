import assert from 'node:assert/strict'
import {
  countableReferralCondition, countableSocialReferralCondition, nonSubresourceReferralPathCondition,
  referralLandedCondition, socialReferralLandedCondition,
} from '../../packages/api-routes/src/ai-referral-status.ts'
import { aiReferralEventsHourly, socialReferralEventsHourly } from '../../packages/db/src/schema.ts'
import { conjunction, getTableConfig } from './query.mjs'

// SQLite lower() and default LIKE fold ASCII. All rule literals are lower-case
// ASCII. Model any folded, NUL-free path, without bounding its length.
function like(pattern, escape) {
  // Reject unescaped SQL wildcards inside an otherwise literal prefix/suffix.
  const text = pattern.replaceAll('!_', '_')
  assert.equal(escape ? text.replaceAll('_', '!_') : text, pattern, pattern)
  if (!escape) assert.ok(!pattern.includes('_'), 'SQL _ matches any single character in ' + pattern)
  const match = /^(?:([a-z0-9/._]+)%|%([a-z0-9/._]+))$/.exec(text)
  assert.ok(match, 'Unsupported LIKE expression ' + pattern)
  return match[1] ? `(str.prefixof "${match[1]}" path)` : `(str.suffixof "${match[2]}" path)`
}

function translate(table, predicate) {
  const { name } = getTableConfig(table)
  assert.ok(table.status.notNull && table.landingPathNormalized.notNull)
  assert.equal(table.status.dataType, 'number')
  assert.equal(table.landingPathNormalized.dataType, 'string')
  return conjunction(predicate, (term, values) => {
    const status = `"${name}"."status" NOT IN (${values.map(() => '?').join(', ')})`
    if (term === status) {
      assert.ok(values.length && values.every(v => Number.isSafeInteger(v) && v >= 0))
      return '(and ' + values.map(v => `(distinct status ${v})`).join(' ') + ')'
    }
    const match = /^LOWER\("([a-z_]+)"\."landing_path_normalized"\) NOT LIKE '([^']+)'( ESCAPE '!')?$/.exec(term)
    assert.equal(match?.[1], name, term)
    return `(not ${like(match[2], Boolean(match[3]))})`
  })
}

const prefixes = ['/_next/static/', '/assets/', '/static/', '/favicon.']
const extensions = ['avif', 'css', 'gif', 'ico', 'jpeg', 'jpg', 'js', 'map', 'mjs', 'otf', 'png', 'svg', 'webmanifest', 'woff', 'woff2']
const resources = [
  ...prefixes.map(p => `(str.prefixof "${p}" path)`),
  ...extensions.map(ext => `(str.suffixof ".${ext}" path)`),
]
const page = `(not (or ${resources.join(' ')}))`
const landed = '(not (or (and (<= 301 status) (<= status 303)) (= status 307) (= status 308)))'
const counted = `(and ${landed} ${page})`

export function referralClaims() {
  const ai = aiReferralEventsHourly
  const social = socialReferralEventsHourly
  return [
    ['AI arrivals', ai, referralLandedCondition(), landed],
    ['Social arrivals', social, socialReferralLandedCondition(), landed],
    ['AI page paths', ai, nonSubresourceReferralPathCondition(), page],
    ['AI page arrivals', ai, countableReferralCondition(), counted],
    ['Social page arrivals', social, countableSocialReferralCondition(), counted],
  ].map(([name, table, predicate, expected]) => ({
    name, variables: { status: 'Int', path: 'String' }, actual: translate(table, predicate), expected,
  }))
}
