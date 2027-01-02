import { describe, expect, it } from 'vitest'
import {
  googleApiDisabledRepair,
  googleAppRefusedRepair,
  googleRepairText,
  googleSignInEndedRepair,
  readGoogleApiDisabled,
} from '../src/index.js'
import { GA4_DATA_API, GA4_NO_ACCESS, googleApiOff, SEARCH_CONSOLE_API } from './fixtures/google-refusals.js'

const refusal = (change?: Parameters<typeof googleApiOff>[1]) => JSON.stringify(googleApiOff(GA4_DATA_API, change), null, 2)

const DATA_API_OFF = {
  ...GA4_DATA_API,
  projectNumber: '123456789',
  enableUrl: 'https://console.developers.google.com/apis/api/analyticsdata.googleapis.com/overview?project=123456789',
}

describe('readGoogleApiDisabled', () => {
  it.each([
    ['the current answer, whatever API was called', refusal(), SEARCH_CONSOLE_API, DATA_API_OFF],
    ['metadata without the sentence', refusal({ message: 'Permission denied.' }), SEARCH_CONSOLE_API, DATA_API_OFF],
    [
      'an API without a title, and the older name for the project',
      refusal({ message: 'Permission denied.', metadata: { consumer: 'project_number:42', service: 'pagespeedonline.googleapis.com' } }),
      SEARCH_CONSOLE_API,
      {
        service: 'pagespeedonline.googleapis.com',
        apiName: 'pagespeedonline.googleapis.com',
        projectNumber: '42',
        enableUrl: 'https://console.developers.google.com/apis/api/pagespeedonline.googleapis.com/overview?project=42',
      },
    ],
    [
      'the older answer, which names the API only in its sentence',
      JSON.stringify({ error: {
        code: 403,
        message: 'Access Not Configured. Web Search Indexing API has not been used in project 77 before or it is disabled. Enable it by visiting '
          + 'https://console.developers.google.com/apis/api/indexing.googleapis.com/overview?project=77 then retry.',
        errors: [{ domain: 'usageLimits', reason: 'accessNotConfigured', extendedHelp: 'https://console.developers.google.com' }],
      } }),
      SEARCH_CONSOLE_API,
      {
        service: 'indexing.googleapis.com',
        apiName: 'Web Search Indexing API',
        projectNumber: '77',
        enableUrl: 'https://console.developers.google.com/apis/api/indexing.googleapis.com/overview?project=77',
      },
    ],
    [
      'the oldest answer, which names no project',
      JSON.stringify({ error: { message: 'The API is not enabled for your project.', errors: [{ reason: 'accessNotConfigured' }] } }),
      SEARCH_CONSOLE_API,
      {
        ...SEARCH_CONSOLE_API,
        projectNumber: null,
        enableUrl: 'https://console.developers.google.com/apis/api/searchconsole.googleapis.com/overview',
      },
    ],
    [
      'a sentence with the project number only in its link to the API library',
      'GSC API error (403): Google Analytics Data API has not been used in project acme-seo before or it is disabled. Enable it by visiting '
        + 'https://console.cloud.google.com/apis/library/analyticsdata.googleapis.com?project=123456789 then retry.',
      SEARCH_CONSOLE_API,
      DATA_API_OFF,
    ],
    [
      'the current reason in an answer that is cut',
      'GSC API error (403): {"error":{"details":[{"reason":"SERVICE_DISABLED","domain":"goog... [truncated]',
      GA4_DATA_API,
      { ...DATA_API_OFF, projectNumber: null, enableUrl: 'https://console.developers.google.com/apis/api/analyticsdata.googleapis.com/overview' },
    ],
    [
      'the older reason in an answer that is cut',
      'GSC API error (403): {"error":{"errors":[{"reason":"accessNotConfigured","domain":"usag... [truncated]',
      GA4_DATA_API,
      { ...DATA_API_OFF, projectNumber: null, enableUrl: 'https://console.developers.google.com/apis/api/analyticsdata.googleapis.com/overview' },
    ],
    [
      'an answer behind a client\'s own words, escaped and cut before its details',
      `GSC API error (403): ${refusal().replaceAll('=', '\\u003d').slice(0, 330)}... [truncated]`,
      GA4_DATA_API,
      DATA_API_OFF,
    ],
    [
      'metadata that does not look like Google\'s: the called API and its own link are used',
      refusal({
        message: 'Permission denied.',
        metadata: { consumer: 'projects/abc', service: 'evil.example/x', serviceTitle: '<b>x</b>', activationUrl: 'https://evil.example/' },
      }),
      GA4_DATA_API,
      { ...GA4_DATA_API, projectNumber: null, enableUrl: 'https://console.developers.google.com/apis/api/analyticsdata.googleapis.com/overview' },
    ],
  ])('reads %s', (_name, answer, called, expected) => {
    expect(readGoogleApiDisabled(answer, called)).toEqual(expected)
  })

  it.each([
    ['an account without access', JSON.stringify(GA4_NO_ACCESS)],
    ['another reason, even beside the same sentence', refusal({ reason: 'BILLING_DISABLED' })],
    ['details that are no list', JSON.stringify({ error: { message: 'Permission denied.', details: { reason: 'SERVICE_DISABLED' } } })],
    ['a service account that is off', 'GSC API error (403): {"error":{"message":"The service account is disabled."}}'],
  ])('does not read %s as an API that is off', (_name, answer) => {
    expect(readGoogleApiDisabled(answer, GA4_DATA_API)).toBeNull()
  })
})

describe('Google repairs', () => {
  it('names the API, its project and the page that enables it', () => {
    const repair = googleApiDisabledRepair(DATA_API_OFF)
    expect(repair).toEqual({
      summary: 'The Google Analytics Data API is not enabled for your Google Cloud project (project 123456789).',
      remediation: `Enable it on this page, wait a few minutes, then try again: ${DATA_API_OFF.enableUrl}`,
    })
    expect(googleRepairText(repair, 'GA4 sync failed')).toBe(
      'GA4 sync failed: the Google Analytics Data API is not enabled for your Google Cloud project (project 123456789). '
      + `Enable it on this page, wait a few minutes, then try again: ${DATA_API_OFF.enableUrl}`,
    )
    expect(googleApiDisabledRepair({ ...DATA_API_OFF, projectNumber: null }).summary)
      .toBe('The Google Analytics Data API is not enabled for your Google Cloud project.')
  })

  it('sends a refused sign-in back to the project that can connect again, with the command of its own source', () => {
    expect(googleSignInEndedRepair('gsc', 'acme site')).toEqual({
      summary: 'The Google sign-in ended.',
      remediation: "Reconnect Google Search Console from the project. From the CLI: `canonry google connect 'acme site'`. The saved data and property stay.",
    })
    // Only the project that made a shared connection can connect again. Its name is not this project's to know.
    // The first sentence is the step, because an alert shows no other.
    expect(googleSignInEndedRepair('ga4', null).remediation).toBe(
      'Reconnect Google Analytics 4 from the project that made the connection, which is another project with this domain. '
      + 'From the CLI: `canonry google connect <project> --type ga4`. The saved data and property stay.',
    )
    // A job can fail before it knows the project, and only a code of Google's is repeated.
    const unknown = 'Reconnect Google Search Console from the project. From the CLI: `canonry google connect <project>`. The saved data and property stay.'
    expect(googleAppRefusedRepair('gsc', undefined, 'invalid_client')).toEqual({
      summary: 'The stored Google credentials are no longer valid (token refresh failed: invalid_client).',
      remediation: `If you use your own Google app, make sure that its client ID and secret are correct. ${unknown}`,
    })
    expect(googleAppRefusedRepair('gsc', undefined, 'The client <b>x</b>').summary)
      .toBe('The stored Google credentials are no longer valid (token refresh failed).')
  })
})
