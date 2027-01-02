import { CheckStatuses, googleApiDisabledRepair, type GoogleApiDisabled } from '@canonry/canonry-contracts'
import type { CheckOutput } from '../types.js'

/**
 * The result for a Google API that is off in the Google Cloud project of the
 * credential. Every account of that project gets the same refusal, so this
 * never says to reconnect, and the account's own access stays untested.
 */
export function googleApiDisabledResult(
  code: 'google.auth.api-disabled' | 'ga.auth.api-disabled',
  data: 'Search Console' | 'GA4',
  api: GoogleApiDisabled,
  details: Record<string, unknown> = {},
): CheckOutput {
  return {
    status: CheckStatuses.fail,
    code,
    ...googleApiDisabledRepair(api),
    details: { ...details, ...api },
    alert: {
      label: 'Google API is off',
      line: `The ${api.apiName} is off, so ${data} data didn't refresh.`,
      next: `Enable it on this page: ${api.enableUrl}`,
    },
  }
}

/**
 * The result for a token refresh that Google answered with a rate limit or an
 * error of its own. It says nothing about the sign-in, so this never says to
 * reconnect and, like no answer at all, hides no symptom.
 */
export function googleRefreshUnavailableResult(
  code: 'google.auth.refresh-unreachable' | 'ga.auth.refresh-unreachable',
  data: 'Search Console' | 'GA4',
  error: string,
  details: Record<string, unknown>,
): CheckOutput {
  return {
    status: CheckStatuses.fail,
    code,
    summary: `Google could not refresh the ${data} token just now: ${error}`,
    remediation: 'Try again later. The sign-in was not tested.',
    details: { ...details, error },
    alert: {
      label: 'Google has a problem',
      line: `Google couldn't renew the sign-in just now, so ${data} data didn't refresh.`,
      next: 'Nothing yet. This ends when Google answers again.',
    },
  }
}
