/** Google APIs as Google's own answers name them. */
export const GA4_DATA_API = { service: 'analyticsdata.googleapis.com', apiName: 'Google Analytics Data API' }
export const GA4_ADMIN_API = { service: 'analyticsadmin.googleapis.com', apiName: 'Google Analytics Admin API' }
export const SEARCH_CONSOLE_API = { service: 'searchconsole.googleapis.com', apiName: 'Google Search Console API' }
export const INDEXING_API = { service: 'indexing.googleapis.com', apiName: 'Web Search Indexing API' }

/** The page that enables an API for the project the answers below name. */
export function enablePage(service: string): string {
  return `https://console.developers.google.com/apis/api/${service}/overview?project=123456789`
}

/** The body of the 403 a Google API sends while it is off in the caller's project, with one field of the answer replaced. */
export function googleApiOff(
  api: { service: string; apiName: string } = GA4_DATA_API,
  change: { message?: string; reason?: string; metadata?: Record<string, unknown> } = {},
) {
  const page = enablePage(api.service)
  return {
    error: {
      code: 403,
      message: change.message ?? `${api.apiName} has not been used in project 123456789 before or it is disabled. Enable it by visiting ${page} then retry. `
        + 'If you enabled this API recently, wait a few minutes for the action to propagate to our systems and retry.',
      status: 'PERMISSION_DENIED',
      details: [
        { '@type': 'type.googleapis.com/google.rpc.Help', links: [{ description: 'Google developers console API activation', url: page }] },
        {
          '@type': 'type.googleapis.com/google.rpc.ErrorInfo',
          reason: change.reason ?? 'SERVICE_DISABLED',
          domain: 'googleapis.com',
          metadata: change.metadata ?? {
            consumer: 'projects/123456789', service: api.service, serviceTitle: api.apiName, activationUrl: page,
          },
        },
      ],
    },
  }
}

/** The body of the 403 for an account without access to a GA4 property: the same status, and nothing to enable. */
export const GA4_NO_ACCESS = {
  error: {
    code: 403,
    message: 'User does not have sufficient permissions for this property. To learn more about Property ID, see https://developers.google.com/analytics/devguides/reporting/data/v1/property-id.',
    status: 'PERMISSION_DENIED',
  },
}

/** The body of the 400 for a token refresh after the person's sign-in ended. */
export const GOOGLE_SIGN_IN_ENDED = { error: 'invalid_grant', error_description: 'Token has been expired or revoked.' }
