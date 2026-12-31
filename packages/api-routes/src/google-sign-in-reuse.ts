import { GoogleApps, validationError, type GoogleApp, type GoogleReusableSignIn } from '@canonry/canonry-contracts'
import { projects, type DatabaseClient } from '@canonry/canonry-db'
import type { GoogleConnectionRecord, GoogleConnectionStore } from './google.js'

/** Search Console and Analytics only. A Business Profile account is tied to the listings it manages. */
export function reusableSource(type: string): 'gsc' | 'ga4' {
  if (type === 'gsc' || type === 'ga4') return type
  throw validationError('type must be "gsc" or "ga4"')
}

/** Whether a website can use another project's Google sign-in, or why not. */
export function signInReuse(
  sameWebsite: boolean, sourceSignedIn: boolean, madeElsewhere: boolean,
): 'same-website' | 'no-sign-in' | 'connected-elsewhere' | 'allowed' {
  if (sameWebsite) return 'same-website'
  if (!sourceSignedIn) return 'no-sign-in'
  if (madeElsewhere) return 'connected-elsewhere'
  return 'allowed'
}

type Grant = Pick<GoogleConnectionRecord, 'grantId' | 'refreshToken' | 'createdAt' | 'createdByProjectId' | 'propertyId'>

/** Whether two readings of one connection hold the same sign-in and choice. A renewed access token changes neither. */
export function isSameGrant(before: Grant | undefined, now: Grant | undefined): boolean {
  if (!before || !now) return before === now
  return before.grantId === now.grantId && before.refreshToken === now.refreshToken && before.createdAt === now.createdAt
    && (before.createdByProjectId ?? null) === (now.createdByProjectId ?? null) && (before.propertyId ?? null) === (now.propertyId ?? null)
}

/**
 * The Google sign-ins of other websites that this one can use. Websites that
 * share a sign-in are one entry. No email address is stored, so an entry is
 * named by the websites it reads. The one this website already uses is left out.
 */
export function listReusableSignIns(
  db: DatabaseClient,
  store: GoogleConnectionStore,
  project: { canonicalDomain: string },
  type: 'gsc' | 'ga4',
  hasApp: (googleApp: GoogleApp) => boolean,
): GoogleReusableSignIn[] {
  const current = store.getConnection(project.canonicalDomain, type)?.refreshToken
  const byGrant = new Map<string, GoogleReusableSignIn>()
  const seen = new Set([project.canonicalDomain])
  const others = db.select({ name: projects.name, domain: projects.canonicalDomain }).from(projects).orderBy(projects.canonicalDomain, projects.name).all()
  for (const other of others) {
    if (seen.has(other.domain)) continue
    seen.add(other.domain)
    const connection = store.getConnection(other.domain, type)
    const grant = connection?.refreshToken
    if (!grant || grant === current || !hasApp(connection.googleApp ?? GoogleApps.own)) continue
    const entry = byGrant.get(grant)
    if (entry) entry.websites.push(other.domain)
    else byGrant.set(grant, { project: other.name, websites: [other.domain] })
  }
  return [...byGrant.values()]
}
