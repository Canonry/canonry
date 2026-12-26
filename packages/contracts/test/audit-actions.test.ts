import { expect, test } from 'vitest'
import { AdsOperationKinds, auditActionCountLabel, auditActionLabel } from '../src/index.js'

// `writeAuditLog` takes only names that have a sentence, so the compiler checks
// that none is missing. These are the names a sentence is worked out for.
test.each([
  ['a plain change', 'measurement-draft.apply-assignments', null, 'Assigned queries to Properties'],
  ['a Google service named by the row', 'google.connected', 'ga4', 'Connected Google Analytics'],
  ['a Google service the row does not name', 'google-marketing.oauth-started', undefined, 'Started connecting a Google service'],
  ['an ads change that worked', 'ads.campaign_pause.succeeded', 'cmp_1', 'Paused a ChatGPT ads campaign'],
  ['an ads change that failed', 'ads.ad_create.failed', 'op_1', 'Could not create a ChatGPT ad'],
  ['an ads change without an answer', 'ads.ad_group_update.unknown', 'op_1', 'Tried to change a ChatGPT ads ad group, with no answer'],
  ['a name from before queries were called queries', 'keywords.deleted', null, 'Removed tracked queries'],
  ['a name this version does not know', 'crm.contact_list.synced', null, 'Crm contact list synced'],
])('names %s', (_case, action, entityId, label) => {
  expect(auditActionLabel({ action, entityId })).toBe(label)
})

test('names every way an ads change can end', () => {
  for (const kind of Object.values(AdsOperationKinds)) {
    const labels = ['succeeded', 'failed', 'unknown', 'reconciled.succeeded', 'reconciled.unknown', 'reconciliation.quarantined']
      .map(outcome => auditActionLabel({ action: `ads.${kind}.${outcome}` }))
    expect(new Set(labels).size).toBe(labels.length)
    expect(labels.join()).not.toMatch(/[_.]/u)
  }
})

test('counts a repeated change in the plural, and never counts a failed alert as sent', () => {
  expect(auditActionCountLabel('notification.sent')).toBe('Alerts sent')
  expect(auditActionCountLabel('notification.failed')).toBe('Alerts not delivered')
  expect(auditActionCountLabel('ads.activation_grant.expired')).toBe(auditActionLabel({ action: 'ads.activation_grant.expired' }))
})
