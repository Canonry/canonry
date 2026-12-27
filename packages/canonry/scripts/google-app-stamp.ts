/**
 * Build-time helper: the Google app that a release carries, from the release
 * job's environment (see `src/canonry-google-app.ts`). Neither value is in
 * the repository. A build without them works, with no built-in sign-in. A
 * build with only one is a mistake in the job, so it stops.
 */
export function readGoogleAppStamp(env: NodeJS.ProcessEnv = process.env): { clientId: string; clientSecret: string } | undefined {
  const clientId = env.CANONRY_GOOGLE_APP_CLIENT_ID?.trim()
  const clientSecret = env.CANONRY_GOOGLE_APP_CLIENT_SECRET?.trim()
  if (!clientId && !clientSecret) return undefined
  if (!clientId || !clientSecret) {
    throw new Error('Set both CANONRY_GOOGLE_APP_CLIENT_ID and CANONRY_GOOGLE_APP_CLIENT_SECRET, or neither.')
  }
  return { clientId, clientSecret }
}
