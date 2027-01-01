import type { AdsOperationKind } from './ads.js'
import type { AuditLogEntry } from './run.js'

/**
 * Every change the server records, with the sentence Change history shows for
 * it. The keys are the only names `writeAuditLog` accepts, so a new change
 * cannot be recorded without its sentence.
 *
 * A sentence says what happened in the past tense, in the words of the
 * dashboard, and never the recorded name. It leaves out who did it: that is the
 * next column.
 */
const AUDIT_ACTION_LABELS = {
  'project.created': 'Created the project',
  'project.updated': 'Updated project settings',
  'project.applied': 'Applied a config file',
  'project.deleted': 'Deleted a project',
  'results.cleared': 'Cleared saved answers',
  'location.added': 'Added a place',
  'location.removed': 'Removed a place',
  'location.default-set': 'Changed the default place',
  'note.created': 'Added a team note',
  'note.updated': 'Updated a team note',
  'note.deleted': 'Removed a team note',

  'queries.appended': 'Added tracked queries',
  'queries.replaced': 'Replaced the tracked queries',
  'queries.deleted': 'Removed tracked queries',
  'queries.merged': 'Merged queries tracked twice',
  'query-tracking.updated': 'Changed the tracked queries',
  'query-tracking.published': 'Changed the tracked queries',
  'query-topic.created': 'Added a query topic',
  'query-topic.updated': 'Changed a query topic',
  'query-topic.deleted': 'Removed a query topic',
  'query-topic.assigned': 'Put queries in a topic',
  'query-topic.unassigned': 'Took queries out of a topic',
  'query-topics.replaced': 'Replaced the query topics',
  'research.created': 'Started query research',
  'discovery.created': 'Started a search for new queries',
  'discovery.promoted': 'Added queries and competitors found by the search',

  'competitor.added': 'Added a competitor',
  'competitors.appended': 'Added competitors',
  'competitors.replaced': 'Replaced the list of competitors',
  'competitors.deleted': 'Stopped tracking competitors',
  'competitors.aliases-updated': 'Changed the other names of a competitor',
  'competitors.aliases-blocked': 'Blocked a name for a competitor',
  'competitors.aliases-unblocked': 'Allowed a blocked competitor name again',
  'competitors.auto-aliases-apply-requested': 'Added competitor names found in answers',
  'competitors.auto-aliases-updated': 'Updated competitor names from answers',
  'cited-sources.looked-up': 'Looked up details of cited pages',
  'source-owners.set': 'Set who owns a cited site',
  'source-owners.removed': 'Removed the owner of a cited site',

  'run.created': 'Started an AI Visibility check',
  'run.fill.created': 'Asked for the missing answers of a check',
  'run.cancelled': 'Cancelled a check or sync',
  'run.refused': 'Skipped a scheduled check because every AI engine keeps failing',
  'schedule.created': 'Added a schedule',
  'schedule.updated': 'Changed a schedule',
  'schedule.deleted': 'Removed a schedule',
  'sentiment.settings-configured': 'Changed sentiment settings',
  'sentiment.job-admitted': 'Started rating answers for sentiment',

  'notification.created': 'Added an alert',
  'notification.updated': 'Changed an alert',
  'notification.deleted': 'Removed an alert',
  'notification.tested': 'Sent a test alert',
  'notifications.replaced': 'Replaced the alerts',
  'notification.sent': 'Sent an alert',
  'notification.failed': 'Could not deliver an alert',
  'notification.review-canceled': 'Dropped an alert about a review',
  'notification.review-undelivered': 'Could not deliver an alert about a review',

  'provider.created': 'Connected an AI engine',
  'provider.updated': 'Changed an AI engine',
  'provider.removed': 'Removed an AI engine',
  'provider.disconnected': 'Disconnected an AI engine',
  'providers.reloaded': 'Reloaded AI engines from the config file',
  'api-key.created': 'Created an API key',
  'api-key.revoked': 'Revoked an API key',
  'user.created': 'Added an account',
  'user.deleted': 'Removed an account',
  'user.invited': 'Invited a person',
  'user.invitation-revoked': 'Withdrew an invitation',
  'user.chatgpt-linked': 'Linked a ChatGPT account',
  'user.chatgpt-plan-connected': 'Connected a ChatGPT plan',
  'user.chatgpt-plan-declined': 'Signed in with ChatGPT without connecting its plan',
  'user.chatgpt-plan-disconnected': 'Disconnected a ChatGPT plan',
  'dashboard-password.created': 'Set the dashboard password',
  'dashboard-password.cleared': 'Removed the dashboard password',
  'dashboard-session.created': 'Signed in to the dashboard',
  'telemetry.updated': 'Changed the sharing of usage statistics',
  'agent.conversation.created': 'Started a chat with Aero',
  'agent.conversation.resumed': 'Continued a chat with Aero',
  'agent.conversation.deleted': 'Deleted a chat with Aero',

  'google.connected': 'Connected a Google service',
  'google.disconnected': 'Disconnected a Google service',
  'google.sitemap.submitted': 'Sent the sitemap to Google',
  // A disconnect or another property put saved history away, or brought it back.
  'gsc.history-moved': 'Moved saved Search Console history',
  'gsc.data-cleared': 'Cleared saved Search Console data',
  'bing.connected': 'Connected Bing Webmaster Tools',
  'bing.disconnected': 'Disconnected Bing Webmaster Tools',
  'bing.history-moved': 'Moved saved Bing history',
  'bing.data-cleared': 'Cleared saved Bing data',
  'ga4.connected': 'Connected Google Analytics',
  'ga4.disconnected': 'Disconnected Google Analytics',
  'ga4.history-moved': 'Moved saved Google Analytics history',
  'ga4.data-cleared': 'Cleared saved Google Analytics data',
  'web-analytics.connected': 'Connected web analytics',
  'web-analytics.reconnected': 'Connected web analytics again',
  'web-analytics.disconnected': 'Disconnected web analytics',
  'social-stats.connected': 'Connected a social account',
  'social-stats.reconnected': 'Connected a social account again',
  'social-stats.disconnected': 'Disconnected a social account',
  'indexnow.key-set': 'Added an IndexNow key',
  'indexnow.key-updated': 'Changed the IndexNow key',
  'indexnow.key-removed': 'Removed the IndexNow key',
  'seo.settings.updated': 'Changed the search data accounts or their spending limits',
  'seo.profile.updated': 'Changed the search data settings',
  'seo.sync.requested': 'Started an update of search data',
  'seo.sync.cancelled': 'Cancelled an update of search data',
  'seo.task.reconciled': 'Settled an unfinished search data request',

  'gbp.disconnected': 'Disconnected Google Business Profile',
  'gbp.account.switched': 'Changed the Business Profile account',
  'gbp.locations.discovered': 'Read the places in Business Profile',
  'gbp.location.selected': 'Started following a place',
  'gbp.location.deselected': 'Stopped following a place',
  // A reply is recorded before and after it is sent, so it can never go out twice.
  'gbp.review-reserved': 'Set a review aside for one reply',
  'gbp.review-reply-claimed': 'Started a reply to a review',
  'gbp.review-reply-accepted': 'Replied to a review',
  'gbp.review-reply-rejected': 'Google refused a reply to a review',
  'gbp.local-post-claimed': 'Started a post for Business Profile',
  'gbp.local-post-result': 'Saved the result of a Business Profile post',

  'google-marketing.oauth-started': 'Started connecting a Google service',
  'google-marketing.connected': 'Connected a Google service',
  'google-ads.selection-updated': 'Changed the Google Ads account',
  'google-ads.sync-requested': 'Started a Google Ads sync',
  'google-ads-sync.requested-on-selection': 'Started a Google Ads sync',
  'google-ads.disconnected': 'Disconnected Google Ads',
  'gtm.selection-updated': 'Changed the Tag Manager container',
  'gtm.sync-requested': 'Started a Tag Manager sync',
  'gtm-sync.requested-on-selection': 'Started a Tag Manager sync',
  'gtm.workspace-followed': 'Followed the Tag Manager container to its new workspace',
  'gtm.disconnected': 'Disconnected Google Tag Manager',
  'conversion-tracking.contract-created': 'Added a conversion to check',
  'conversion-tracking.contract-updated': 'Changed a conversion to check',
  'conversion-tracking.contract-deleted': 'Removed a conversion to check',

  'ads.connected': 'Connected ChatGPT ads',
  'ads.disconnected': 'Disconnected ChatGPT ads',
  'ads.activation_grant.approved': 'Approved the start of a ChatGPT ads campaign',
  'ads.activation_grant.expired': 'Let the approval to start a ChatGPT ads campaign run out',
  'ads.activation_grant.revocation_requested': 'Asked to withdraw the approval to start a ChatGPT ads campaign',
  'ads.activation_grant.revoked': 'Withdrew the approval to start a ChatGPT ads campaign',
  'ads.campaign_tree_activate.claimed': 'Began starting a ChatGPT ads campaign',

  'traffic.cloud-run.connected': 'Connected Cloud Run logs',
  'traffic.cloud-run.renamed': 'Renamed the Cloud Run logs',
  'traffic.cloud-run.synced': 'Read the server logs',
  'traffic.cloudflare.connected': 'Connected Cloudflare logs',
  'traffic.cloudflare.queue-connected': 'Connected a Cloudflare log queue',
  'traffic.cloudflare.queue-synced': 'Read the server logs',
  'traffic.vercel.connected': 'Connected Vercel logs',
  'traffic.vercel.synced': 'Read the server logs',
  'traffic.wordpress.connected': 'Connected WordPress visit logs',
  'traffic.wordpress.synced': 'Read the server logs',
  'traffic.generic-log.connected': 'Connected an access log',
  'traffic.source.activated': 'Changed where server logs come from',
  'traffic.source.reset': 'Reset the reading of server logs',
  'traffic.source.gap-declared': 'Accepted a gap in the server logs',

  'wordpress.connected': 'Connected WordPress',
  'wordpress.disconnected': 'Disconnected WordPress',
  'wordpress.onboarded': 'Set up WordPress',
  'wordpress.post-created': 'Created a WordPress post',
  'wordpress.post-updated': 'Changed a WordPress post',
  'wordpress.page-created': 'Created a WordPress page',
  'wordpress.page-updated': 'Changed a WordPress page',
  'wordpress.page-meta-updated': 'Changed the search title or description of a WordPress page',
  'wordpress.media-uploaded': 'Uploaded a file to WordPress',
  'webflow.connected': 'Connected Webflow',
  'webflow.disconnected': 'Disconnected Webflow',
  'webflow.collection_mapped': 'Matched the fields of a Webflow collection',
  'webflow.page-meta-updated': 'Changed the search title or description of a Webflow page',
  'webflow.asset-metadata-created': 'Started uploading an image to Webflow',
  'webflow.asset-uploaded': 'Uploaded an image to Webflow',
  // Webflow took the write; the next row says that Canonry saved it as well.
  'webflow.draft-create-acknowledged': 'Sent a new draft to Webflow',
  'webflow.draft-update-acknowledged': 'Sent a changed draft to Webflow',
  'webflow.draft-created': 'Created a Webflow draft',
  'webflow.draft-updated': 'Changed a Webflow draft',
  'webflow.item_publish_requested': 'Asked Webflow to publish an item',
  'webflow.item_unpublish_requested': 'Asked Webflow to unpublish an item',
  'webflow.draft-published': 'Published a Webflow item',
  'webflow.draft-unpublished': 'Unpublished a Webflow item',

  'measurement-draft.created': 'Started changing the Advanced setup',
  'measurement-draft.discarded': 'Discarded the changes to the Advanced setup',
  'measurement-draft.published': 'Published the Advanced setup',
  'measurement-draft.published-noop': 'Published the Advanced setup with no change',
  'measurement-draft.upsert-target': 'Saved a Property',
  'measurement-draft.rename-target': 'Renamed a Property',
  'measurement-draft.confirm-target-names': 'Changed which Property names count as mentions',
  'measurement-draft.merge-targets': 'Merged Properties',
  'measurement-draft.exclude-target': 'Left out a Property',
  'measurement-draft.rebind-target': 'Moved a Property to another address',
  'measurement-draft.apply-assignments': 'Assigned queries to Properties',
  'measurement-draft.replace-assignments': 'Changed the queries of Properties',
  'measurement-draft.apply-paired-assignments': 'Assigned queries to Properties',
  'measurement-draft.route-markets': 'Assigned queries to markets',
  'measurement-draft.remove-assignment': 'Took a query off a Property',
  'measurement-draft.clear-assignments': 'Took queries off Properties',
  'measurement-draft.classify-assignments': 'Marked queries as branded or non-brand',
  'measurement-draft.upsert-group': 'Saved a group of Properties',
  'measurement-draft.apply-group-membership': 'Changed which Properties a group holds',
  'measurement-draft.remove-group': 'Removed a group of Properties',
  'measurement-draft.upsert-market': 'Saved a market',
  'measurement-draft.upsert-competitor': 'Saved a competitor for a market',
  'measurement-draft.pin-competitor': 'Added a competitor for a market',
  'measurement-draft.remove-competitor': 'Removed a competitor from a market',
  'measurement.discovery.imported': 'Imported pages from the sitemap',
  'measurement.discovery.selection_applied': 'Added Properties from the sitemap',
  'measurement-plan.published': 'Published the Advanced setup',
  'measurement-plan.deactivated': 'Turned off the Advanced setup',
  'measurement-query-set.created': 'Saved a set of queries',
  'measurement-query-set.replaced': 'Changed a set of queries',
  'measurement-query-set.deleted': 'Removed a set of queries',
  'measurement-query-template.created': 'Saved a query template',
  'measurement-query-template.replaced': 'Changed a query template',
  'measurement-query-template.applied': 'Added queries from a template',
  'measurement-query-template.deleted': 'Removed a query template',
  'measurement-segment.retired': 'Retired a segment',

  'demo.seeded': 'Created the demo project',
  'demo.site-health.snapshot': 'Saved Agent Readiness results',

  // Older versions called a query a keyword.
  'keywords.appended': 'Added tracked queries',
  'keywords.replaced': 'Replaced the tracked queries',
  'keywords.deleted': 'Removed tracked queries',
} as const satisfies Readonly<Record<string, string>>

/** What each ChatGPT ads change did, and the same change as the thing that was tried. */
const ADS_OPERATIONS: Readonly<Record<AdsOperationKind, { done: string; tried: string }>> = {
  image_upload: { done: 'Uploaded an image for ChatGPT ads', tried: 'upload an image for ChatGPT ads' },
  campaign_create: { done: 'Created a ChatGPT ads campaign', tried: 'create a ChatGPT ads campaign' },
  campaign_update: { done: 'Changed a ChatGPT ads campaign', tried: 'change a ChatGPT ads campaign' },
  campaign_pause: { done: 'Paused a ChatGPT ads campaign', tried: 'pause a ChatGPT ads campaign' },
  campaign_archive: { done: 'Archived a ChatGPT ads campaign', tried: 'archive a ChatGPT ads campaign' },
  campaign_tree_activate: { done: 'Started a ChatGPT ads campaign', tried: 'start a ChatGPT ads campaign' },
  ad_group_create: { done: 'Created a ChatGPT ads ad group', tried: 'create a ChatGPT ads ad group' },
  ad_group_update: { done: 'Changed a ChatGPT ads ad group', tried: 'change a ChatGPT ads ad group' },
  ad_group_pause: { done: 'Paused a ChatGPT ads ad group', tried: 'pause a ChatGPT ads ad group' },
  ad_group_archive: { done: 'Archived a ChatGPT ads ad group', tried: 'archive a ChatGPT ads ad group' },
  ad_create: { done: 'Created a ChatGPT ad', tried: 'create a ChatGPT ad' },
  ad_update: { done: 'Changed a ChatGPT ad', tried: 'change a ChatGPT ad' },
  ad_pause: { done: 'Paused a ChatGPT ad', tried: 'pause a ChatGPT ad' },
  ad_archive: { done: 'Archived a ChatGPT ad', tried: 'archive a ChatGPT ad' },
}

/** ChatGPT ads can take a change without an answer, so a change can end four ways, and be looked at again later. */
type AdsOperationOutcome =
  | 'succeeded'
  | 'failed'
  | 'unknown'
  | 'reconciled.succeeded'
  | 'reconciled.unknown'
  | 'reconciliation.quarantined'

/** A name the change log may record. Rows of older versions can hold others. */
export type AuditAction = keyof typeof AUDIT_ACTION_LABELS | `ads.${AdsOperationKind}.${AdsOperationOutcome}`

const LABELS: ReadonlyMap<string, string> = new Map([
  ...Object.entries(AUDIT_ACTION_LABELS),
  ...Object.entries(ADS_OPERATIONS).flatMap(([kind, { done, tried }]) => Object.entries({
    succeeded: done,
    failed: `Could not ${tried}`,
    unknown: `Tried to ${tried}, with no answer`,
    'reconciled.succeeded': `${done}, confirmed later`,
    'reconciled.unknown': `Tried to ${tried}, still with no answer`,
    'reconciliation.quarantined': `Tried to ${tried}, and gave up waiting for an answer`,
  } satisfies Record<AdsOperationOutcome, string>).map(([outcome, label]) => [`ads.${kind}.${outcome}`, label] as const)),
])

/** How a day's count names the changes that Canonry makes by itself: "Alerts sent, 2". */
const COUNTED_LABELS: ReadonlyMap<string, string> = new Map(Object.entries({
  'traffic.cloud-run.synced': 'Server logs read',
  'traffic.cloudflare.queue-synced': 'Server logs read',
  'traffic.vercel.synced': 'Server logs read',
  'traffic.wordpress.synced': 'Server logs read',
  'notification.sent': 'Alerts sent',
  'notification.failed': 'Alerts not delivered',
  'notification.review-canceled': 'Alerts about reviews dropped',
  'notification.review-undelivered': 'Alerts about reviews not delivered',
  'run.refused': 'Scheduled checks skipped',
  'seo.sync.requested': 'Search data updates started',
  'google-ads.sync-requested': 'Google Ads syncs started',
  'gtm.sync-requested': 'Tag Manager syncs started',
  'sentiment.job-admitted': 'Sentiment ratings started',
  'competitors.auto-aliases-updated': 'Competitor names updated',
  'queries.merged': 'Repeated queries merged',
  'gtm.workspace-followed': 'Tag Manager containers followed',
  'demo.seeded': 'Sample data added',
  'demo.site-health.snapshot': 'Sample data added',
} satisfies Partial<Record<AuditAction, string>>))

const GOOGLE_SERVICES: ReadonlyMap<string, string> = new Map([
  ['gsc', 'Google Search Console'],
  ['ga4', 'Google Analytics'],
  ['gbp', 'Google Business Profile'],
  ['google-ads', 'Google Ads'],
  ['gtm', 'Google Tag Manager'],
])

/** A name with no sentence, from another version: its words, without the punctuation. */
function wordsOf(action: string): string {
  const words = action.replace(/[._-]+/gu, ' ').trim()
  return words.charAt(0).toUpperCase() + words.slice(1)
}

/** The sentence for one row of the change log. */
export function auditActionLabel({ action, entityId }: Pick<AuditLogEntry, 'action' | 'entityId'>): string {
  const label = LABELS.get(action)
  if (label === undefined) return wordsOf(action)
  // One name covers every Google service. The row's own id says which one.
  return label.replace('a Google service', GOOGLE_SERVICES.get(entityId ?? '') ?? 'a Google service')
}

/** The same change where it is counted, such as a day of automatic changes. */
export function auditActionCountLabel(action: string): string {
  return COUNTED_LABELS.get(action) ?? auditActionLabel({ action })
}
