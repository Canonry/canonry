import { CANONRY_GOOGLE_SIGN_IN_SERVICE, canonryGoogleAppSources, isLoopbackHttpUrl, type GoogleConnectionType } from '@canonry/canonry-contracts'

/**
 * The service that signs in with Canonry's own Google app, or undefined when
 * `CANONRY_GOOGLE_SIGN_IN_SERVICE=off`. The only other value is an address on
 * this computer, to test the service itself (`apps/connect`).
 */
export function googleSignInService(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const value = env.CANONRY_GOOGLE_SIGN_IN_SERVICE?.trim()
  if (!value) return CANONRY_GOOGLE_SIGN_IN_SERVICE
  if (value.toLowerCase() === 'off') return undefined
  // It receives Google tokens, so a mistyped address must not become a third party.
  if (!isLoopbackHttpUrl(value)) throw new Error('CANONRY_GOOGLE_SIGN_IN_SERVICE must be "off" or an http://localhost address.')
  return new URL(value).origin
}

/**
 * What the built-in sign-in offers here. `CANONRY_GOOGLE_SIGN_IN_PREVIEW=ga4` adds
 * Analytics to a test build, until Google approves it for everyone.
 */
export function googleSignInSources(env: NodeJS.ProcessEnv = process.env): GoogleConnectionType[] {
  return canonryGoogleAppSources(env.CANONRY_GOOGLE_SIGN_IN_PREVIEW)
}
