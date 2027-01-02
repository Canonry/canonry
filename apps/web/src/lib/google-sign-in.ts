import { GoogleApps, googleAppForSignIn, isSafeSignInAddress, type GoogleApp, type GoogleConnectionType, type GoogleSettingsSummaryDto } from '@canonry/canonry-contracts'

/**
 * The Google app a sign-in for this source would use on this page, or null
 * when someone must add their own app first. The server applies the same rule.
 */
export function googleSignInApp(google: GoogleSettingsSummaryDto | null | undefined, type: GoogleConnectionType): GoogleApp | null {
  const app = googleAppForSignIn(
    google?.configured === true,
    google?.builtInSources?.includes(type) === true,
    typeof window !== 'undefined' && isSafeSignInAddress(window.location.href),
  )
  return app === GoogleApps.own || app === GoogleApps.canonry ? app : null
}
