import { createGuardedFetch, EgressRefusedError } from '@canonry/canonry-api-routes'
import { isLoopbackBindHost } from './serve-endpoint.js'

// A sitemap, and every address it lists, is untrusted. Only an explicitly
// selected local site can authorize loopback, on its exact origin at every hop.
const publicFetch = createGuardedFetch()
const localFetch = createGuardedFetch({ allowLoopback: true })

/** The origin `url` may be read from on loopback: the connected site's own, when that site is local. */
export function localSiteOrigin(connectedSite: string | undefined, url: string): string | undefined {
  const site = connectedSite ? URL.parse(connectedSite) : null
  return site && site.hostname && isLoopbackBindHost(site.hostname) && URL.parse(url)?.origin === site.origin
    ? site.origin : undefined
}

/** Fetch an address a site or its sitemap named, under the egress policy. */
export function fetchSiteUrl(url: string, localOrigin: string | undefined, init: RequestInit): Promise<Response> {
  if (!localOrigin) return publicFetch(url, init)
  return localFetch(url, init, {
    allowTarget: target => target.origin === localOrigin,
    onRedirect: ({ to }) => {
      if (to.origin !== localOrigin) throw new EgressRefusedError(`Refused to connect to ${to.host}: outside the selected local site`, true)
    },
  })
}
