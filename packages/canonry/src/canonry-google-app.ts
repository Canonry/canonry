/**
 * Canonry's own Google app: a Desktop OAuth client that lets an install
 * connect Search Console without a Google Cloud project of its own.
 *
 * Google's policy keeps client credentials out of public repositories, so
 * they are never in the source. The release build stamps them in as
 * `__CANONRY_GOOGLE_APP__` (`../tsup.config.ts`,
 * `../scripts/google-app-stamp.ts`). A Desktop client's secret reaches every
 * install, so it protects nothing by itself: PKCE and the local return
 * address do. A source build has no app, and offers only the own-app setup.
 */
declare const __CANONRY_GOOGLE_APP__: { clientId: string; clientSecret: string } | undefined

/** The environment first, for a test of a source build, then the build's own stamp. */
export function resolveCanonryGoogleApp(env: NodeJS.ProcessEnv = process.env): { clientId: string; clientSecret: string } | undefined {
  const clientId = env.CANONRY_GOOGLE_APP_CLIENT_ID?.trim()
  const clientSecret = env.CANONRY_GOOGLE_APP_CLIENT_SECRET?.trim()
  if (clientId && clientSecret) return { clientId, clientSecret }
  // `typeof` on an undeclared global is safe; a bare read would throw when
  // the define is absent.
  return typeof __CANONRY_GOOGLE_APP__ === 'object' ? __CANONRY_GOOGLE_APP__ : undefined
}
