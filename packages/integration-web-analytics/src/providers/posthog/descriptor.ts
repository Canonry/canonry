import { WebAnalyticsCountUnits, type WebAnalyticsProviderDescriptor } from '@canonry/canonry-contracts'

export const posthogDescriptor: WebAnalyticsProviderDescriptor = {
  id: 'posthog',
  displayName: 'PostHog',
  description: 'AI-referred web sessions and entry pages from a saved PostHog Cloud Endpoint. Connect with a read key. To authorize one-time creation, also supply a separate createEndpointKey.',
  countUnit: WebAnalyticsCountUnits.sessions,
  vendorDocsUrl: 'https://posthog.com/docs/endpoints',
  docsPath: 'docs/web-analytics/posthog.md',
  credentials: [
    {
      key: 'apiKey', label: 'Read key', kind: 'secret', required: true, identifiesSource: false,
      description: 'Personal API key limited to this project with endpoint:read. Project secrets cannot inspect the saved definition.',
    },
    {
      key: 'createEndpointKey', label: 'One-time creation key', kind: 'secret', required: false, identifiesSource: false,
      description: 'Only supply to authorize creation of the missing Canonry Endpoint. Requires endpoint:write. Never saved. Revoke after setup.',
    },
  ],
  settings: [
    {
      key: 'projectId', label: 'PostHog project ID', kind: 'text', required: true, identifiesSource: true,
      description: 'Positive numeric ID from PostHog project settings.',
    },
    {
      key: 'region', label: 'Cloud region', kind: 'choice', options: ['us', 'eu'], default: 'us', required: false, identifiesSource: true,
      description: 'US or EU PostHog Cloud.',
    },
    {
      key: 'landingPages', label: 'Entry page detail', kind: 'choice', options: ['paths', 'omit'], default: 'paths',
      required: false, identifiesSource: true,
      description: 'Choose omit when site paths may identify a person. This disables page breakdowns and URL matcher attribution.',
    },
    {
      key: 'host', label: 'Entry host', kind: 'text', required: false, identifiesSource: true,
      description: 'Optional exact lowercase hostname, including www if applicable. Omit to count all hosts in the PostHog project.',
    },
  ],
  maxSyncDays: 30,
}
