import { WebAnalyticsCountUnits, type WebAnalyticsProviderDescriptor } from '@canonry/canonry-contracts'

/** Defaults follow the Amplitude Browser SDK's page-view tracking and web attribution. */
export const AMPLITUDE_DEFAULT_SETTINGS = {
  region: 'us',
  eventType: '[Amplitude] Page Viewed',
  pageProperty: '[Amplitude] Page URL',
  referrerProperty: 'referring_domain',
  utmSourceProperty: 'utm_source',
} as const

/**
 * Amplitude Analytics through the Dashboard REST API
 * (https://amplitude.com/docs/apis/analytics/dashboard-rest): Event
 * Segmentation for the counts, the events list to prove a key pair. Counts
 * page-view events (`totals`), never users or sessions.
 */
export const amplitudeDescriptor: WebAnalyticsProviderDescriptor = {
  id: 'amplitude',
  displayName: 'Amplitude',
  description: 'Amplitude Analytics, read through its Dashboard REST API. Counts page-view events that arrived from an AI assistant, by AI source and page, plus all page-view events per day.',
  countUnit: WebAnalyticsCountUnits.page_views,
  vendorDocsUrl: 'https://amplitude.com/docs/apis/analytics/dashboard-rest',
  docsPath: 'docs/web-analytics/amplitude.md',
  credentials: [
    {
      key: 'apiKey',
      label: 'API key',
      description: 'The Amplitude project\'s API key, from the project\'s settings in Amplitude.',
      kind: 'secret',
      required: true,
      // The key pair names one Amplitude project; a new key is another project's data.
      identifiesSource: true,
    },
    {
      key: 'secretKey',
      label: 'Secret key',
      description: 'The same project\'s secret key. Rotating it keeps the stored counts.',
      kind: 'secret',
      required: true,
      identifiesSource: false,
    },
  ],
  settings: [
    {
      key: 'region',
      label: 'Data region',
      description: 'Where the Amplitude project stores its data: us (amplitude.com) or eu (analytics.eu.amplitude.com). A refused key is often a project in the other region.',
      kind: 'choice',
      options: ['us', 'eu'],
      default: AMPLITUDE_DEFAULT_SETTINGS.region,
      required: false,
      identifiesSource: true,
    },
    {
      key: 'eventType',
      label: 'Page view event',
      description: 'The event counted as one page view. The Browser SDK sends "[Amplitude] Page Viewed" when page-view tracking is on; set the site\'s own event if it tracks page views itself.',
      kind: 'text',
      default: AMPLITUDE_DEFAULT_SETTINGS.eventType,
      required: false,
      identifiesSource: true,
    },
    {
      key: 'pageProperty',
      label: 'Page property',
      description: 'Event property holding the page. The Browser SDK\'s "[Amplitude] Page URL" is the address without its query string, so pages keep their host and the same path on two sites stays two pages. A path-only property also works but cannot tell sites apart. Query strings are never stored.',
      kind: 'text',
      default: AMPLITUDE_DEFAULT_SETTINGS.pageProperty,
      required: false,
      identifiesSource: true,
    },
    {
      key: 'referrerProperty',
      label: 'Referrer property',
      description: 'Event property holding the referring host. The Browser SDK adds referring_domain to page views that have a referrer.',
      kind: 'text',
      default: AMPLITUDE_DEFAULT_SETTINGS.referrerProperty,
      required: false,
      identifiesSource: true,
    },
    {
      key: 'utmSourceProperty',
      label: 'UTM source property',
      description: 'Event property holding utm_source, counted only on page views with no referrer (an assistant app opening a tagged link).',
      kind: 'text',
      default: AMPLITUDE_DEFAULT_SETTINGS.utmSourceProperty,
      required: false,
      identifiesSource: true,
    },
  ],
  // Daily Event Segmentation answers up to 365 days per request; 180 keeps a
  // sync's query cost well inside the hourly limit, as GA4's detail window does.
  maxSyncDays: 180,
}
