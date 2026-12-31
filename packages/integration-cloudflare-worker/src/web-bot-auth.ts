/** Runs inside the generated Worker. Only validated public directories enter the edge cache. */
import { isRetryableHttpError, withRetry } from '@canonry/canonry-contracts'
import { component, verifySignature } from 'http-message-sig'
import { isInnerList, parseDictionary } from 'structured-headers'
import { HTTP_MESSAGE_SIGNATURES_DIRECTORY, HTTP_MESSAGE_SIGNATURE_TAG, parseSignatureAgentHeader, verify, type WebBotVerifier } from 'web-bot-auth'
import { verifierFromJWK } from 'web-bot-auth/crypto'

const DIRECTORY_TAG = 'http-message-signatures-directory'
const DIRECTORY_TYPE = 'application/http-message-signatures-directory+json'
const DIRECTORY_LIMIT = 32 * 1024
const MAX_AGE_SECONDS = 300
const CLOCK_SKEW_SECONDS = 10

// Request evidence is evaluated at arrival, even if the origin took a long
// time to reply. Never extend the signing window for queue delivery.
function currentSignature(created: number, expires: number, observed: number): boolean {
  return created < expires && created <= observed + CLOCK_SKEW_SECONDS
    && observed < expires && observed <= created + MAX_AGE_SECONDS
}

function activeKey(start: number | undefined, end: number | undefined, observed: number): boolean {
  return (start === undefined || start <= observed) && (end === undefined || observed < end)
}

export function candidate(headers: Headers, agents: readonly string[]): boolean {
  const header = headers.get('signature-agent')
  if (!header || !headers.get('signature') || !headers.get('signature-input')) return false
  try {
    return parseSignatureAgentHeader(header).entries.some(entry => agents.includes(entry.uri))
  } catch {
    // A malformed visitor header must not suppress ordinary bot telemetry.
    return false
  }
}

// The library applies clockSkew to both expiry and maxAge. Reject stale
// inputs before resolution and pin verification to that exact label.
function freshLabel(headers: Headers, observed: number): string | undefined {
  const inputs = parseDictionary(headers.get('signature-input') ?? '')
  let selected: string | undefined
  for (const [label, member] of inputs) {
    if (!isInnerList(member) || member[1].get('tag') !== HTTP_MESSAGE_SIGNATURE_TAG) continue
    const algorithm = member[1].get('alg')
    if (algorithm !== undefined && algorithm !== 'ed25519') continue
    // As in web-bot-auth, never choose between ambiguous request signatures.
    if (selected !== undefined) return undefined
    const created = member[1].get('created')
    const expires = member[1].get('expires')
    if (typeof created !== 'number' || typeof expires !== 'number' || !currentSignature(created, expires, observed)) return undefined
    selected = label
  }
  if (!selected) return undefined
  const signature = parseDictionary(headers.get('signature') ?? '').get(selected)?.[0]
  return signature instanceof ArrayBuffer && signature.byteLength === 64 ? selected : undefined
}

async function fetchDirectory(url: string): Promise<Response> {
  const signal = AbortSignal.timeout(3000)
  const options = {
    signal,
    // workerd supports manual or follow. Only a 200 from this origin is eligible.
    redirect: 'manual' as const,
    headers: { accept: DIRECTORY_TYPE },
    cache: 'no-store' as const,
  }
  return withRetry(async () => {
    const response = await fetch(url, options)
    if (response.status === 200) return response
    await response.body?.cancel()
    throw Object.assign(new Error('Directory unavailable'), { status: response.status })
  }, { signal, maxRetries: 1, baseDelayMs: 250, isRetryable: isRetryableHttpError })
}

async function directoryBytes(response: Response): Promise<Uint8Array<ArrayBuffer>> {
  const reader = response.body?.getReader()
  if (!reader) throw new Error('Empty directory')
  try {
    if (response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== DIRECTORY_TYPE) {
      throw new Error('Unexpected directory type')
    }
    const bytes = new Uint8Array(DIRECTORY_LIMIT)
    let used = 0
    for (;;) {
      const chunk = await reader.read()
      if (chunk.done) return bytes.subarray(0, used)
      if (used + chunk.value.length > DIRECTORY_LIMIT) throw new Error('Oversized directory')
      bytes.set(chunk.value, used)
      used += chunk.value.length
    }
  } finally {
    await reader.cancel()
  }
}

type DirectoryKey = JsonWebKey & { nbf?: number, exp?: number }

async function directoryKey(bytes: Uint8Array, keyId: string, observed: number): Promise<WebBotVerifier | undefined> {
  const directory = JSON.parse(new TextDecoder().decode(bytes)) as { keys?: (DirectoryKey | null)[] }
  if (!Array.isArray(directory.keys) || directory.keys.length > 32) return undefined
  let first: WebBotVerifier | undefined
  for (const key of directory.keys) {
    if (key?.kty !== 'OKP' || key.crv !== 'Ed25519' || key.d !== undefined || typeof key.x !== 'string') continue
    if (key.nbf !== undefined && !Number.isSafeInteger(key.nbf)) continue
    if (key.exp !== undefined && !Number.isSafeInteger(key.exp)) continue
    if (!activeKey(key.nbf, key.exp, observed)) continue
    // A publisher's kid may be an opaque rotation label. Only trust the
    // computed RFC 7638 thumbprint. A malformed sibling cannot mask a valid key.
    try {
      const verifier = await verifierFromJWK(key)
      if (verifier.keyid === keyId) return verifier
      first ??= verifier
    } catch {
      continue
    }
  }
  // Even an unknown request key can warm a cold cache if a published
  // key authenticates the directory. It cannot authenticate that request.
  return first
}

function directoryTtl(created: number, expires: number, now: number): number {
  if (created >= expires || expires <= now) return 0
  return expires - now < 60 ? expires - now : 60
}

// Named cache prevents collisions with public site routes. Never reuse a
// visitor request as a key or propagate the directory server's cookies.
async function storeDirectory(cache: Cache, key: string, response: Response, bytes: Uint8Array<ArrayBuffer>, ttl: number) {
  const headers = new Headers({ 'cache-control': 'public, max-age=' + ttl })
  for (const name of ['content-type', 'signature-input', 'signature', 'content-digest']) {
    const value = response.headers.get(name)
    if (value !== null) headers.set(name, value)
  }
  await cache.put(key, new Response(bytes, { headers }))
}

async function directoryVerifier(agent: string, keyId: string, observed: number, site: string): Promise<WebBotVerifier | undefined> {
  if (!/^[\w-]{43}$/.test(keyId)) return undefined
  const url = agent + HTTP_MESSAGE_SIGNATURES_DIRECTORY
  const cacheKey = new URL('/.well-known/canonry-web-bot-auth/' + encodeURIComponent(agent), site).href
  const cache = typeof caches === 'undefined' ? undefined : await caches.open('canonry-web-bot-auth-v1').catch(() => undefined)
  const cached = await cache?.match(cacheKey).catch(() => undefined)
  const response = cached ?? await fetchDirectory(url)
  // Recheck the binding, digest and key on every hit. A new key ID never
  // forces a second fetch while an earlier directory is still cached.
  if (response.status !== 200) return undefined
  const bytes = await directoryBytes(response)
  const verifier = await directoryKey(bytes, keyId, observed)
  if (!verifier) return undefined
  const requested = verifier.keyid === keyId
  if (!requested && (cached || !cache)) return undefined
  const digest = response.headers.get('content-digest')
  if (digest !== null) {
    const sha256 = parseDictionary(digest).get('sha-256')?.[0]
    if (!(sha256 instanceof ArrayBuffer)) return undefined
    const expected = new Uint8Array(sha256)
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
    if (expected.length !== hash.length || !hash.every((byte, i) => byte === expected[i])) return undefined
  }

  // A rotating directory has a separate binding for each key. YouBot still
  // signs the request authority in the earlier profile without the req flag.
  const inputs = parseDictionary(response.headers.get('signature-input') ?? '')
  // Do not cache when a binding depends on a field that would be rewritten
  // or removed (e.g. Date, Cache-Control or a cookie).
  const cacheable = [...inputs.values()].every(([components, params]) =>
    params.get('tag') !== DIRECTORY_TAG || (Array.isArray(components) && components.every(([name]) =>
      name === '@authority' || name === 'content-type' || name === 'content-digest')))
  for (const [label, member] of inputs) {
    if (!isInnerList(member) || member[1].get('keyid') !== verifier.keyid || member[1].get('tag') !== DIRECTORY_TAG) continue
    const legacy = member[0].some(([name, params]) => name === '@authority' && !params.has('req'))
    const message = legacy
      ? new Request(url, { headers: response.headers })
      : {
          kind: 'response' as const, status: response.status, request: new Request(url),
          fields: Array.from(response.headers, ([name, value]) => ({ name, value })),
        }
    const binding = await verifySignature(message, {
      label,
      policy: {
        algorithms: ['ed25519'],
        clockSkew: CLOCK_SKEW_SECONDS,
        requiredComponents: [legacy ? '@authority' : component('@authority', { req: true })],
        requiredParameters: ['created', 'expires', 'keyid', 'tag'],
      },
      resolveVerifier: () => verifier,
    }).catch(() => undefined)
    if (!binding || binding.parameters.tag !== DIRECTORY_TAG || binding.parameters.keyid !== verifier.keyid) continue
    const ttl = directoryTtl(binding.parameters.created!, binding.parameters.expires!, Math.floor(Date.now() / 1000))
    if (ttl === 0) continue
    if (!cached && cache && cacheable) {
      // Cache availability does not decide whether the request is authentic.
      await storeDirectory(cache, cacheKey, response, bytes, ttl).catch(() => undefined)
    }
    return requested ? verifier : undefined
  }
  return undefined
}

export async function evidence(request: Request, agents: readonly string[], observedAt: string) {
  const now = new Date(observedAt)
  const observed = Math.floor(now.getTime() / 1000)
  try {
    const label = freshLabel(request.headers, observed)
    if (!label) return undefined
    const verified = await verify(request, {
      label,
      maxAge: MAX_AGE_SECONDS,
      algorithms: ['ed25519'],
      now,
      clockSkew: CLOCK_SKEW_SECONDS,
      resolver: candidate => {
        // Only the signed dictionary member may select the registered origin.
        const origin = agents.find(agent => agent === candidate.signatureAgent?.uri)
        return origin ? directoryVerifier(origin, candidate.keyid, observed, request.url) : undefined
      },
      validate: result => currentSignature(result.created.getTime() / 1000, result.expires.getTime() / 1000, observed),
    })
    const agent = verified.signatureAgent?.uri
    return agent ? { agent, keyId: verified.keyid } : undefined
  } catch {
    // A malformed signature or an unavailable directory proves nothing.
    // Keep ordinary telemetry eligible and never log request headers.
    return undefined
  }
}
