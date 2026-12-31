import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { cloudflareEdgeEventBatchSchema, type CloudflareEdgeEvent, type CloudflareEdgeEventBatch } from '@canonry/canonry-contracts'
import { DEFAULT_AI_REFERRER_RULES } from '@canonry/canonry-integration-traffic'
import { describe, expect, it, vi } from 'vitest'
import { ruleTokens } from '../../integration-traffic/test/fixtures/rule-tokens.js'
import { canonicalizeCloudflareJson } from '../src/canonical-json.js'
import {
  DEFAULT_BOT_LIST,
  generateWorkerScript,
  generateWranglerToml,
} from '../src/script.js'
import {
  CLOUDFLARE_DIRECT_PUSH_SECRET_BINDINGS,
  CLOUDFLARE_WORKER_BINDINGS,
} from '../src/types.js'
import { verifyRequestSignature } from '../src/verify.js'

const BASE_OPTS = {
  deliveryMode: 'direct-push' as const,
  workerVersion: '1.0.0',
  botList: DEFAULT_BOT_LIST,
}

const WORKER_ENV = {
  CANONRY_DELIVERY_MODE: 'direct-push',
  CANONRY_SOURCE_ID: 'src_abc123',
  CANONRY_INGEST_URL: 'https://canonry.example.com/api/v1/projects/foo/traffic/cloudflare/ingest',
  CANONRY_WORKER_VERSION: '1.0.0',
  CANONRY_BEARER_TOKEN: 'tok_secret_value',
  CANONRY_HMAC_SECRET: 'hmac_secret_value',
}

const BASE_WRANGLER_OPTS = {
  deliveryMode: 'direct-push' as const,
  sourceId: WORKER_ENV.CANONRY_SOURCE_ID,
  hostname: 'example.com',
  ingestUrl: WORKER_ENV.CANONRY_INGEST_URL,
  workerVersion: WORKER_ENV.CANONRY_WORKER_VERSION,
}

const QUEUE_WORKER_ENV = {
  CANONRY_DELIVERY_MODE: 'queue-pull',
  CANONRY_SOURCE_ID: 'src_queue123',
  CANONRY_WORKER_VERSION: '1.0.0',
  CANONRY_TRAFFIC_QUEUE: {
    send: vi.fn(async () => {}),
  },
}

const QUEUE_WRANGLER_OPTS = {
  deliveryMode: 'queue-pull' as const,
  sourceId: QUEUE_WORKER_ENV.CANONRY_SOURCE_ID,
  hostname: 'example.com',
  workerVersion: QUEUE_WORKER_ENV.CANONRY_WORKER_VERSION,
  queueName: 'canonry-traffic-src_queue123',
}

interface GeneratedRequest {
  url: string
  headers: { get(name: string): string | null }
  cf: { botScore: number } | null
}

interface GeneratedWorker {
  fetch(
    request: Request,
    env: Record<string, unknown>,
    ctx: { waitUntil(task: Promise<unknown>): void },
  ): Promise<Response>
}

function executableModuleSource(script: string): string {
  return script.replace('export default', 'globalThis.generatedWorker =')
}

function generatedShouldForward(options: { botScoreMaxForward?: number } = {}): (request: GeneratedRequest) => boolean {
  const scope: {
    generatedWorker?: GeneratedWorker
    shouldForward?: (request: GeneratedRequest) => boolean
  } = {}
  const exposePredicate = new Function(
    'globalThis',
    `${executableModuleSource(generateWorkerScript({ ...BASE_OPTS, ...options }))}\n` +
      'globalThis.shouldForward = shouldForward',
  )
  exposePredicate(scope)
  return scope.shouldForward!
}

function request(url: string, referer?: string, userAgent = 'Mozilla/5.0'): GeneratedRequest {
  const headers = new Map<string, string>()
  headers.set('user-agent', userAgent)
  if (referer) headers.set('referer', referer)
  return {
    url,
    headers: { get: name => headers.get(name.toLowerCase()) ?? null },
    cf: null,
  }
}

const shouldForward = generatedShouldForward()

async function runGeneratedWorker(
  ingestStatuses: number[],
  envOverrides: Record<string, string> = {},
): Promise<{
  ingestCalls: number
  ingestInit: RequestInit | undefined
  cancelledBodies: number
  warn: ReturnType<typeof vi.fn>
}> {
  const waitUntilTasks: Promise<unknown>[] = []
  const warn = vi.fn()
  const cancelBody = vi.fn(async () => {})
  let ingestCalls = 0
  let ingestInit: RequestInit | undefined
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (typeof input !== 'string') return new Response('origin', { status: 200 })
    ingestCalls += 1
    ingestInit = init
    const status = ingestStatuses.shift() ?? 200
    return {
      ok: status >= 200 && status < 300,
      status,
      body: { cancel: cancelBody },
    } as unknown as Response
  })
  const immediateTimeout = (callback: () => void): number => {
    callback()
    return 0
  }
  const scope: { generatedWorker?: GeneratedWorker } = {}
  const evaluate = new Function(
    'globalThis',
    'fetch',
    'crypto',
    'console',
    'setTimeout',
    executableModuleSource(generateWorkerScript(BASE_OPTS)),
  )
  evaluate(scope, fetchMock, globalThis.crypto, { warn }, immediateTimeout)

  const generatedRequest = new Request('https://example.com/?utm_source=chatgpt', {
    headers: { 'cf-ray': 'evt_retry_test', 'user-agent': 'Mozilla/5.0' },
  })
  Object.defineProperty(generatedRequest, 'cf', { value: null })
  const response = await scope.generatedWorker!.fetch(
    generatedRequest,
    { ...WORKER_ENV, ...envOverrides },
    { waitUntil: task => { waitUntilTasks.push(task) } },
  )
  expect(await response.text()).toBe('origin')
  expect(waitUntilTasks).toHaveLength(1)
  await Promise.all(waitUntilTasks)
  return { ingestCalls, ingestInit, cancelledBodies: cancelBody.mock.calls.length, warn }
}

describe('generateWorkerScript', () => {
  it('ships the complete signature library notices without any bearer or HMAC secrets', () => {
    const script = generateWorkerScript(BASE_OPTS)
    const library = createRequire(import.meta.url).resolve('http-message-sig')
    expect(script).toContain(readFileSync(resolve(library, '../../LICENSE'), 'utf8').replaceAll('\r\n', '\n'))
    expect(script).not.toContain(WORKER_ENV.CANONRY_BEARER_TOKEN)
    expect(script).not.toContain(WORKER_ENV.CANONRY_HMAC_SECRET)
    expect(script).toContain(`env.${CLOUDFLARE_WORKER_BINDINGS.bearerToken}`)
    expect(script).toContain(`env.${CLOUDFLARE_WORKER_BINDINGS.hmacSecret}`)
    // An operator reads this line to see which bot list a deployed script carries.
    expect(script).toContain(`// bot-list version: ${DEFAULT_BOT_LIST.version}`)
  })

  it('forwards every canonical AI referrer domain and its subdomains', () => {
    for (const { domain } of DEFAULT_AI_REFERRER_RULES) {
      expect(shouldForward(request('https://example.com/', `https://${domain}/answer`))).toBe(true)
      expect(shouldForward(request('https://example.com/', `https://chat.${domain}/answer`))).toBe(true)
    }
  })

  it('forwards every classifier rule\'s token, static files included', () => {
    // On a static file only the keyword list forwards a request; the
    // unlisted-agent net skips static files, so it cannot mask a missing token.
    for (const { ruleId, token, userAgent } of ruleTokens()) {
      expect(shouldForward(request('https://example.com/logo.png', undefined, userAgent)), `${ruleId}: ${token}`).toBe(true)
    }
  })

  it('forwards AI utm_source evidence on the request or same-site referrer URL', () => {
    for (const { domain } of DEFAULT_AI_REFERRER_RULES) {
      const token = domain.split('.')[0]!
      expect(shouldForward(request(`https://example.com/?utm_source=${token}`))).toBe(true)
      expect(shouldForward(request(
        'https://example.com/app.js',
        `https://example.com/landing?utm_source=${domain}`,
      ))).toBe(true)
    }
  })

  it('does not treat unrelated host substrings or UTM sources as AI evidence', () => {
    expect(shouldForward(request('https://example.com/', 'https://mail.google.com/'))).toBe(false)
    expect(shouldForward(request('https://example.com/', 'https://snapchat.com/'))).toBe(false)
    expect(shouldForward(request('https://example.com/?utm_source=newsletter'))).toBe(false)
  })

  it('returns the origin response when edge filtering throws', async () => {
    const warn = vi.fn()
    const fetchMock = vi.fn(async () => new Response('origin', { status: 200 }))
    const scope: { generatedWorker?: GeneratedWorker } = {}
    const evaluate = new Function(
      'globalThis',
      'fetch',
      'crypto',
      'console',
      'setTimeout',
      executableModuleSource(generateWorkerScript(BASE_OPTS)),
    )
    evaluate(scope, fetchMock, globalThis.crypto, { warn }, setTimeout)
    const brokenRequest = {
      url: 'https://example.com/',
      headers: { get: () => { throw new Error('broken header accessor') } },
      cf: null,
    } as unknown as Request

    const response = await scope.generatedWorker!.fetch(
      brokenRequest,
      WORKER_ENV,
      { waitUntil: () => { throw new Error('must not schedule') } },
    )

    expect(await response.text()).toBe('origin')
    expect(fetchMock).toHaveBeenCalledOnce()
    expect(warn).toHaveBeenCalledWith(
      'Canonry traffic filter failed',
      expect.objectContaining({ sourceId: WORKER_ENV.CANONRY_SOURCE_ID }),
    )
  })

  it('returns the origin response when waitUntil scheduling throws', async () => {
    const warn = vi.fn()
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (typeof input !== 'string') return new Response('origin', { status: 200 })
      return new Response('', { status: 200 })
    })
    const scope: { generatedWorker?: GeneratedWorker } = {}
    const evaluate = new Function(
      'globalThis',
      'fetch',
      'crypto',
      'console',
      'setTimeout',
      executableModuleSource(generateWorkerScript(BASE_OPTS)),
    )
    evaluate(scope, fetchMock, globalThis.crypto, { warn }, setTimeout)
    const generatedRequest = new Request('https://example.com/?utm_source=chatgpt', {
      headers: { 'cf-ray': 'evt_wait_until_failure', 'user-agent': 'Mozilla/5.0' },
    })
    Object.defineProperty(generatedRequest, 'cf', { value: null })

    const response = await scope.generatedWorker!.fetch(
      generatedRequest,
      WORKER_ENV,
      { waitUntil: () => { throw new Error('waitUntil unavailable') } },
    )

    expect(await response.text()).toBe('origin')
    expect(warn).toHaveBeenCalledWith(
      'Canonry traffic delivery scheduling failed',
      expect.objectContaining({ sourceId: WORKER_ENV.CANONRY_SOURCE_ID }),
    )
  })

  it.each([404, 500])('preserves an origin %s response byte for byte', async (status) => {
    const waitUntilTasks: Promise<unknown>[] = []
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (typeof input !== 'string') {
        return new Response('origin response body', {
          status,
          headers: { 'x-origin-proof': 'unchanged' },
        })
      }
      return new Response('', { status: 200 })
    })
    const scope: { generatedWorker?: GeneratedWorker } = {}
    const evaluate = new Function(
      'globalThis',
      'fetch',
      'crypto',
      'console',
      'setTimeout',
      executableModuleSource(generateWorkerScript(BASE_OPTS)),
    )
    evaluate(scope, fetchMock, globalThis.crypto, { warn: vi.fn() }, setTimeout)
    const generatedRequest = new Request('https://example.com/?utm_source=chatgpt')
    Object.defineProperty(generatedRequest, 'cf', { value: null })

    const response = await scope.generatedWorker!.fetch(
      generatedRequest,
      WORKER_ENV,
      { waitUntil: task => { waitUntilTasks.push(task) } },
    )

    expect(response.status).toBe(status)
    expect(response.headers.get('x-origin-proof')).toBe('unchanged')
    expect(await response.text()).toBe('origin response body')
    await Promise.all(waitUntilTasks)
  })

  it('posts signed canonical JSON with the deployed version and source identity', async () => {
    const result = await runGeneratedWorker([200], { CANONRY_WORKER_VERSION: '1.0.7' })
    const body = String(result.ingestInit?.body)
    const payload = JSON.parse(body) as unknown
    expect(body).toBe(canonicalizeCloudflareJson(payload))

    const headers = new Headers(result.ingestInit?.headers)
    expect(result.ingestInit?.method).toBe('POST')
    expect(headers.get('Authorization')).toBe(`Bearer ${WORKER_ENV.CANONRY_BEARER_TOKEN}`)
    expect(headers.get('X-Canonry-Worker-Version')).toBe('1.0.7')
    expect(headers.get('X-Canonry-Source-Id')).toBe(WORKER_ENV.CANONRY_SOURCE_ID)
    expect(headers.get('user-agent')).toBe('canonry-cloudflare-worker/1.0.7')
    const timestamp = headers.get('X-Canonry-Timestamp')!
    expect(verifyRequestSignature({
      timestamp,
      signature: headers.get('X-Canonry-Signature')!,
      payload,
      secret: WORKER_ENV.CANONRY_HMAC_SECRET,
      nowSeconds: Number(timestamp),
      acceptLegacyJson: false,
    })).toEqual({ ok: true })
  })

  it('retries transient ingest failures without blocking the origin response', async () => {
    const result = await runGeneratedWorker([503, 200])
    expect(result.ingestCalls).toBe(2)
    expect(result.cancelledBodies).toBe(2)
    expect(result.warn).not.toHaveBeenCalled()
  })

  it('does not retry a permanent ingest rejection and logs no secrets', async () => {
    const result = await runGeneratedWorker([401])
    expect(result.ingestCalls).toBe(1)
    expect(result.warn).toHaveBeenCalledOnce()
    expect(JSON.stringify(result.warn.mock.calls)).not.toContain(WORKER_ENV.CANONRY_BEARER_TOKEN)
    expect(JSON.stringify(result.warn.mock.calls)).not.toContain(WORKER_ENV.CANONRY_HMAC_SECRET)
  })

  it('fails delivery closed for an unsupported mode without masking the origin response', async () => {
    const result = await runGeneratedWorker([], { CANONRY_DELIVERY_MODE: 'logpush' })
    expect(result.ingestCalls).toBe(0)
    expect(result.warn).toHaveBeenCalledOnce()
  })

  it('treats a custom botScoreMaxForward as the score threshold', () => {
    const filter = generatedShouldForward({ botScoreMaxForward: 42 })
    const visit = request('https://example.com/')
    expect(filter({ ...visit, cf: { botScore: 41 } })).toBe(true)
    expect(filter({ ...visit, cf: { botScore: 42 } })).toBe(false)
  })

  it('attests only signed requests for registered origins and keeps failed checks on the ordinary filter', async () => {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519')
    const { crv, kty, x } = publicKey.export({ format: 'jwk' })
    const keyId = createHash('sha256').update(JSON.stringify({ crv, kty, x })).digest('base64url')
    const now = Math.floor(Date.now() / 1000)
    // Pin the generated Worker's wall clock across the real retry delay.
    class EdgeDate extends Date {
      constructor(value?: string | number) { super(value ?? now * 1000) }
      static override now() { return now * 1000 }
    }
    const grok = 'https://cursorusercontent.com'
    const you = 'https://you.com'
    const exa = 'https://crawler.exa.ai'
    // Construct the two RFC 9421 signature bases independently of the Worker.
    function signed(base: string, tag: string, expires = now + 90, created = now - 1) {
      const fields = base.split('\n').map(line => line.split(': ')[0]).join(' ')
      const params = '(' + fields + ');created=' + created + ';expires=' + expires +
        ';keyid="' + keyId + '";alg="ed25519";tag="' + tag + '"'
      const bytes = Buffer.from(base + '\n"@signature-params": ' + params)
      return {
        'signature-input': 'sig1=' + params,
        signature: 'sig1=:' + sign(null, bytes, privateKey).toString('base64') + ':',
      }
    }

    let directoryCreated = now
    let directoryExpires = now + 90
    let keyExpiry = now + 600
    let badBinding = false
    let badDigest = false
    let multipleDigests = false
    let multipleLabels = false
    let extraSignedField = false
    let redirect = false
    let failure = 0
    const lookups: string[] = []
    const entries = new Map<string, Response>()
    let cacheAvailable = false
    const storage = {
      async open() {
        if (!cacheAvailable) throw new Error('cache unavailable')
        return {
          async match(key: string) { return entries.get(key)?.clone() },
          async put(key: string, response: Response) { entries.set(key, response.clone()) },
        }
      },
    }
    const events: CloudflareEdgeEvent[] = []
    const send = (batch: CloudflareEdgeEventBatch) => { events.push(...batch.events) }
    const fetchMock = async (input: Request | string, init?: RequestInit) => {
      if (typeof input !== 'string') return new Response('unchanged', { status: 403 })
      if (input === WORKER_ENV.CANONRY_INGEST_URL) {
        send(cloudflareEdgeEventBatchSchema.parse(JSON.parse(String(init?.body))))
        return new Response(null)
      }
      lookups.push(input)
      if (init?.redirect !== 'manual' || new Headers(init.headers).has('cookie')) throw new Error('unsafe fetch')
      if (failure) {
        const status = failure
        failure = 0
        return new Response(null, { status })
      }
      const { origin, host } = new URL(input)
      const body = JSON.stringify({ keys: [
        null,
        { kty, crv, x: 'broken' },
        { kty, crv, kid: 'rotation-2026', x, exp: keyExpiry },
      ] })
      const sha256 = 'sha-256=:' + createHash('sha256').update(body).digest('base64') + ':'
      const digest = multipleDigests
        ? 'sha-512=:' + createHash('sha512').update(body).digest('base64') + ':, ' + sha256 + ';v=1'
        : sha256
      const base = (origin === you ? '"@authority"' : '"@authority";req') + ': ' + (badBinding ? 'other.test' : host) +
        (origin === grok ? '\n"content-digest": ' + digest : '') +
        (extraSignedField ? '\n"cache-control": private' : '')
      const binding = signed(base, 'http-message-signatures-directory', directoryExpires, directoryCreated)
      if (multipleLabels) {
        const other = signed(base, 'other-purpose')
        binding['signature-input'] = other['signature-input'].replace('sig1=', 'other=') + ', ' + binding['signature-input']
        binding.signature = other.signature.replace('sig1=', 'other=') + ', ' + binding.signature
      }
      return new Response(badDigest ? body + ' ' : body, { status: redirect ? 302 : 200, headers: {
        ...(redirect && { location: 'https://redirect.example.org/' }),
        'content-type': 'application/http-message-signatures-directory+json',
        ...(origin === grok && { 'content-digest': digest }),
        'set-cookie': 'private=directory-only',
        'cache-control': 'private',
        ...binding,
      } })
    }
    function worker(deliveryMode: 'direct-push' | 'queue-pull'): GeneratedWorker {
      const source = generateWorkerScript({ ...BASE_OPTS, deliveryMode })
      return new Function('fetch', 'Date', 'caches', source.replace('export default', 'return'))(fetchMock, EdgeDate, storage) as GeneratedWorker
    }
    const queue = worker('queue-pull')
    const push = worker('direct-push')
    const queueEnv = { ...QUEUE_WORKER_ENV, CANONRY_TRAFFIC_QUEUE: { send } }
    async function visit(agent: string, options: {
      host?: string, expires?: number, created?: number, userAgent?: string, push?: boolean,
      unsignedAgent?: boolean, dictionary?: boolean, malformed?: boolean, shortSignature?: boolean,
      ambiguous?: boolean, unknownKey?: boolean,
    } = {}) {
      const signer = JSON.stringify(agent)
      const agentField = options.dictionary ? '"signature-agent";key="sig1"' : '"signature-agent"'
      const base = '"@authority": example.com' + (options.unsignedAgent ? '' : '\n' + agentField + ': ' + signer)
      const header = options.dictionary ? 'first="' + you + '", sig1=' + signer : signer
      const fields = signed(base, 'web-bot-auth', options.expires, options.created)
      if (options.ambiguous) {
        fields['signature-input'] += ', ' + fields['signature-input'].replace('sig1=', 'second=')
        fields.signature += ', ' + fields.signature.replace('sig1=', 'second=')
      }
      if (options.unknownKey) fields['signature-input'] = fields['signature-input'].replace(keyId, 'a'.repeat(43))
      const req = new Request('https://' + (options.host ?? 'example.com') + '/shop', { headers: {
        'user-agent': options.userAgent ?? 'Mozilla/5.0 Chrome/151.0.0.0',
        'signature-agent': options.malformed ? 'sig1=' : header, cookie: 'private=never-forward',
        ...fields,
        ...(options.shortSignature && { signature: 'sig1=:AQID:' }),
      } })
      const tasks: Promise<unknown>[] = []
      const response = await (options.push ? push : queue).fetch(
        req, options.push ? WORKER_ENV : queueEnv, { waitUntil: task => { tasks.push(task) } },
      )
      expect(response.status).toBe(403)
      expect(await response.text()).toBe('unchanged')
      await Promise.all(tasks)
    }

    await visit('https://cursorusercontent.com.example.org')
    await visit(grok, { unsignedAgent: true })
    await visit('https://other.test', { dictionary: true })
    await visit(grok, { shortSignature: true })
    await visit(grok, { ambiguous: true })
    expect(lookups).toEqual([])
    failure = 503
    await visit(grok)
    expect(lookups).toEqual(Array(2).fill(grok + '/.well-known/http-message-signatures-directory'))
    await visit(you, { push: true })
    await visit(exa, { expires: now + 3600 })
    expect(events.map(event => event.webBotAuth)).toEqual([grok, you, exa].map(agent => ({ agent, keyId })))
    expect(JSON.stringify(events)).not.toMatch(/never-forward|signature-input|sig1=/)
    await visit(grok, { dictionary: true })
    expect(events.pop()?.webBotAuth).toEqual({ agent: grok, keyId })
    expect(lookups.at(-1)).toBe(grok + '/.well-known/http-message-signatures-directory')
    directoryCreated = now + 10
    await visit(grok, { created: now + 10 })
    expect(events.pop()?.webBotAuth).toEqual({ agent: grok, keyId })
    await visit(grok, { created: now - 300 })
    expect(events.pop()?.webBotAuth).toEqual({ agent: grok, keyId })
    const beforeStale = lookups.length
    await visit(grok, { created: now + 11 })
    await visit(grok, { created: now - 301 })
    await visit(grok, { expires: now - 1, created: now - 3 })
    await visit(grok, { expires: now })
    expect(lookups).toHaveLength(beforeStale)
    directoryCreated = now + 11
    await visit(grok)
    directoryCreated = now - 5
    directoryExpires = now - 1
    await visit(grok)
    directoryExpires = now + 90
    await visit(grok, { host: 'other.test' })
    badBinding = true
    await visit(grok)
    badBinding = false
    multipleLabels = true
    await visit(grok)
    expect(events.pop()?.webBotAuth).toEqual({ agent: grok, keyId })
    multipleLabels = false
    multipleDigests = true
    await visit(grok)
    expect(events.pop()?.webBotAuth).toEqual({ agent: grok, keyId })
    cacheAvailable = true
    badDigest = true
    await visit(grok)
    badDigest = false
    multipleDigests = false
    redirect = true
    await visit(grok)
    redirect = false
    keyExpiry = now - 1
    await visit(grok)
    expect(events).toHaveLength(3)
    keyExpiry = now + 600
    failure = 404
    await visit(you, { userAgent: 'YouBot/1.0' })
    expect(events).toHaveLength(4)
    expect(events.at(-1)).toMatchObject({ userAgent: 'YouBot/1.0', status: 403 })
    expect(events.at(-1)).not.toHaveProperty('webBotAuth')
    await visit(you, { userAgent: 'YouBot/1.0', malformed: true })
    expect(events).toHaveLength(5)
    expect(events.at(-1)).not.toHaveProperty('webBotAuth')
    expect(entries.size).toBe(0)

    extraSignedField = true
    await visit(grok)
    expect(events.pop()?.webBotAuth).toEqual({ agent: grok, keyId })
    expect(entries.size).toBe(0)
    extraSignedField = false
    // Cold, warm, a second origin with the same key, then a corrupted hit.
    // A cache hit never extends the directory binding or bypasses its digest.
    const cold = lookups.length
    await visit(you, { unknownKey: true })
    expect(events).toHaveLength(5)
    await visit(you)
    await visit(you, { push: true })
    directoryExpires = now + 8
    await visit(grok, { dictionary: true })
    expect(lookups.slice(cold)).toEqual([you, grok].map(origin => origin + '/.well-known/http-message-signatures-directory'))
    expect(events.slice(5).map(event => event.webBotAuth)).toEqual([you, you, grok].map(agent => ({ agent, keyId })))
    expect([...entries.values()].map(response => [
      response.headers.get('cache-control'), response.headers.get('set-cookie'),
    ])).toEqual([['public, max-age=60', null], ['public, max-age=8', null]])
    const [cachedKey, cached] = [...entries].at(-1)!
    entries.set(cachedKey, new Response(await cached.text() + ' ', { headers: cached.headers }))
    await visit(grok)
    expect(events).toHaveLength(8)
    expect(lookups).toHaveLength(cold + 2)
  })

  it('sends the same edge batch to the Queue binding inside waitUntil', async () => {
    const queueSend = vi.fn(async () => {})
    const scope: { generatedWorker?: GeneratedWorker } = {}
    const evaluate = new Function(
      'globalThis',
      'fetch',
      'crypto',
      'console',
      'setTimeout',
      executableModuleSource(generateWorkerScript({ ...BASE_OPTS, deliveryMode: 'queue-pull' })),
    )
    evaluate(scope, vi.fn(async () => new Response('origin')), globalThis.crypto, { warn: vi.fn() }, setTimeout)

    const waitUntilTasks: Promise<unknown>[] = []
    const generatedRequest = new Request('https://example.com/?utm_source=chatgpt', {
      headers: { 'cf-ray': 'evt_queue_test', 'user-agent': 'Mozilla/5.0' },
    })
    Object.defineProperty(generatedRequest, 'cf', { value: null })
    const response = await scope.generatedWorker!.fetch(
      generatedRequest,
      { ...QUEUE_WORKER_ENV, CANONRY_TRAFFIC_QUEUE: { send: queueSend } },
      { waitUntil: task => { waitUntilTasks.push(task) } },
    )

    expect(await response.text()).toBe('origin')
    await Promise.all(waitUntilTasks)
    expect(queueSend).toHaveBeenCalledWith(expect.objectContaining({
      schemaVersion: 1,
      workerVersion: '1.0.0',
      events: [expect.objectContaining({ eventId: 'evt_queue_test' })],
    }), { contentType: 'json' })
  })

  it('does not emit direct-push secrets or ingest configuration for queue workers', () => {
    const script = generateWorkerScript({ ...BASE_OPTS, deliveryMode: 'queue-pull' })
    expect(script).toContain(`env.${CLOUDFLARE_WORKER_BINDINGS.trafficQueue}`)
    expect(script).not.toContain(`env.${CLOUDFLARE_WORKER_BINDINGS.ingestUrl}`)
    expect(script).not.toContain(`env.${CLOUDFLARE_WORKER_BINDINGS.bearerToken}`)
    expect(script).not.toContain(`env.${CLOUDFLARE_WORKER_BINDINGS.hmacSecret}`)
  })
})

describe('generateWorkerScript page views', () => {
  const PAGE_VIEW_OPTS = { ...BASE_OPTS, workerVersion: '1.0.0+page-views', forwardPageViews: true }

  function pageViewPredicate(): (request: unknown) => boolean {
    const scope: { shouldForward?: (request: unknown) => boolean } = {}
    new Function('globalThis', `${executableModuleSource(generateWorkerScript(PAGE_VIEW_OPTS))}\nglobalThis.shouldForward = shouldForward`)(scope)
    return scope.shouldForward!
  }

  function browserRequest(url: string, headers: Record<string, string>, method = 'GET') {
    const all: Record<string, string> = { 'user-agent': 'Mozilla/5.0 (Macintosh) Chrome/155.0.0.0 Safari/537.36', ...headers }
    return { url, method, headers: { get: (name: string) => all[name.toLowerCase()] ?? null }, cf: null }
  }

  it('leaves the default Worker without any page-view code', () => {
    for (const deliveryMode of ['direct-push', 'queue-pull'] as const) {
      const script = generateWorkerScript({ ...BASE_OPTS, deliveryMode })
      expect(script).not.toContain('isPageView')
      expect(script).not.toContain('page views')
    }
    expect(shouldForward(request('https://example.com/rooms'))).toBe(false)
  })

  it('forwards document loads and form posts from browsers', () => {
    const shouldForward = pageViewPredicate()
    expect(shouldForward(browserRequest('https://example.com/rooms', { 'sec-fetch-dest': 'document' }))).toBe(true)
    expect(shouldForward(browserRequest('https://example.com/book', { 'sec-fetch-dest': 'document' }, 'POST'))).toBe(true)
    expect(shouldForward(browserRequest('https://example.com/rooms', { accept: 'text/html,application/xhtml+xml' }))).toBe(true)
  })

  it('does not forward assets, data calls, prefetches or non-browser clients as page views', () => {
    const shouldForward = pageViewPredicate()
    expect(shouldForward(browserRequest('https://example.com/hero.png', { 'sec-fetch-dest': 'image' }))).toBe(false)
    expect(shouldForward(browserRequest('https://example.com/api/cart', { 'sec-fetch-dest': 'empty' }, 'POST'))).toBe(false)
    expect(shouldForward(browserRequest('https://example.com/app.css', { accept: 'text/html,*/*' }))).toBe(false)
    expect(shouldForward(browserRequest('https://example.com/rooms', { 'sec-fetch-dest': 'document', 'sec-purpose': 'prefetch;prerender' }))).toBe(false)
    expect(shouldForward(browserRequest('https://example.com/rooms', { 'sec-fetch-dest': 'document' }, 'PUT'))).toBe(false)
    expect(shouldForward(browserRequest('https://example.com/rooms', { 'user-agent': 'curl/8.7.1', accept: 'text/html' }))).toBe(false)
  })

  it('still forwards AI evidence and names the variant in the header', () => {
    const script = generateWorkerScript(PAGE_VIEW_OPTS)
    expect(script).toContain('// page views: forwarded')
    expect(script).toContain('// worker version: 1.0.0+page-views')
    expect(pageViewPredicate()(request('https://example.com/?utm_source=chatgpt.com'))).toBe(true)
    expect(() => new Function('globalThis', executableModuleSource(script))).not.toThrow()
  })

  it('delivers a plain page view to the Queue binding', async () => {
    const queueSend = vi.fn(async () => {})
    const scope: { generatedWorker?: GeneratedWorker } = {}
    new Function('globalThis', 'fetch', 'crypto', 'console', 'setTimeout',
      executableModuleSource(generateWorkerScript({ ...PAGE_VIEW_OPTS, deliveryMode: 'queue-pull' })),
    )(scope, vi.fn(async () => new Response('origin')), globalThis.crypto, { warn: vi.fn() }, setTimeout)
    const waitUntilTasks: Promise<unknown>[] = []
    const generatedRequest = new Request('https://example.com/rooms', {
      headers: { 'cf-ray': 'evt_page_view', 'user-agent': 'Mozilla/5.0 Chrome/155', 'sec-fetch-dest': 'document', referer: 'https://www.google.com/' },
    })
    Object.defineProperty(generatedRequest, 'cf', { value: null })
    await scope.generatedWorker!.fetch(generatedRequest, { ...QUEUE_WORKER_ENV, CANONRY_TRAFFIC_QUEUE: { send: queueSend } }, { waitUntil: task => { waitUntilTasks.push(task) } })
    await Promise.all(waitUntilTasks)
    expect(queueSend).toHaveBeenCalledWith(expect.objectContaining({
      events: [expect.objectContaining({ eventId: 'evt_page_view', path: '/rooms', referer: 'https://www.google.com/' })],
    }), { contentType: 'json' })
  })
})

describe('generateWorkerScript unlisted agents', () => {
  const AGENT_UA = 'ExampleAgent/2.0 (+https://agent.example/about)'

  function agentRequest(url: string, userAgent: string, method = 'GET'): GeneratedRequest & { method: string } {
    return { ...request(url, undefined, userAgent), method }
  }

  it('forwards self-identified bots and agents the keyword list does not name', () => {
    for (const userAgent of [
      'meta-externalfetcher/1.1',
      'Example-User/1.0',
      'Mozilla/5.0 (compatible; Example-User/1.0; +https://agent.example/about)',
      'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/120.0.0.0 Safari/537.36',
    ]) {
      expect(shouldForward(agentRequest('https://example.com/products/tank', userAgent)), userAgent).toBe(true)
    }
  })

  it('forwards agents reading text files, sitemaps, feeds and PDFs, and HEAD requests', () => {
    for (const path of ['/', '/llms.txt', '/robots.txt', '/sitemap.xml', '/guide.pdf']) {
      expect(shouldForward(agentRequest(`https://example.com${path}`, AGENT_UA)), path).toBe(true)
    }
    expect(shouldForward(agentRequest('https://example.com/rooms', AGENT_UA, 'HEAD'))).toBe(true)
  })

  it('does not forward browsers, generic HTTP tools, static files or writes', () => {
    for (const userAgent of [
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/155.0.0.0 Safari/537.36',
      'Mozilla/5.0',
      'curl/8.7.1',
      'python-requests/2.32.3',
      'Python/3.12 aiohttp/3.9.5',
      'Go-http-client/2.0',
      'axios/1.7.2',
      'Dalvik/2.1.0 (Linux; U; Android 13; Pixel 7 Build/TQ3A.230805.001)',
      'node',
      '',
    ]) {
      expect(shouldForward(agentRequest('https://example.com/rooms', userAgent)), userAgent).toBe(false)
    }
    for (const path of ['/hero.png', '/app.js', '/site.css', '/font.woff2']) {
      expect(shouldForward(agentRequest(`https://example.com${path}`, AGENT_UA)), path).toBe(false)
    }
    expect(shouldForward(agentRequest('https://example.com/rooms', AGENT_UA, 'POST'))).toBe(false)
  })
})

describe('DEFAULT_BOT_LIST', () => {
  it('has a non-empty, dated version string so the staleness check can compare', () => {
    expect(DEFAULT_BOT_LIST.version).toMatch(/\d{4}-\d{2}-\d{2}/)
  })
})

describe('generateWranglerToml', () => {
  it('emits module metadata and non-secret direct-push vars', () => {
    const toml = generateWranglerToml(BASE_WRANGLER_OPTS)
    expect(toml).toMatch(/^name\s*=\s*"canonry-traffic-src_abc123"/m)
    expect(toml).toMatch(/^main\s*=/m)
    expect(toml).toContain('[vars]')
    expect(toml).toContain('CANONRY_DELIVERY_MODE = "direct-push"')
    expect(toml).toContain('CANONRY_SOURCE_ID = "src_abc123"')
    expect(toml).toContain(`CANONRY_INGEST_URL = "${WORKER_ENV.CANONRY_INGEST_URL}"`)
    expect(toml).toContain('CANONRY_WORKER_VERSION = "1.0.0"')
  })

  it('emits the Cloudflare account id as top-level Wrangler configuration', () => {
    const toml = generateWranglerToml({
      ...BASE_WRANGLER_OPTS,
      accountId: 'account_123',
    })
    expect(toml).toMatch(/^account_id = "account_123"$/m)
    expect(toml.indexOf('account_id')).toBeLessThan(toml.indexOf('[vars]'))
  })

  it('omits account_id when connect did not receive one', () => {
    expect(generateWranglerToml(BASE_WRANGLER_OPTS)).not.toMatch(/^account_id\s*=/m)
  })

  it('names required secret bindings without containing their values', () => {
    const toml = generateWranglerToml(BASE_WRANGLER_OPTS)
    expect(toml).toContain('[secrets]')
    expect(toml).toContain('required = ["CANONRY_BEARER_TOKEN", "CANONRY_HMAC_SECRET"]')
    for (const binding of CLOUDFLARE_DIRECT_PUSH_SECRET_BINDINGS) {
      expect(toml).toContain(`wrangler secret put ${binding}`)
    }
    expect(toml).not.toContain(WORKER_ENV.CANONRY_BEARER_TOKEN)
    expect(toml).not.toContain(WORKER_ENV.CANONRY_HMAC_SECRET)
  })

  it('sets compatibility_date to a recent ISO date', () => {
    const toml = generateWranglerToml(BASE_WRANGLER_OPTS)
    expect(toml).toMatch(/compatibility_date\s*=\s*"\d{4}-\d{2}-\d{2}"/)
  })

  it('leaves route attachment manual and gives the exact safe Dashboard steps', () => {
    const toml = generateWranglerToml({
      ...BASE_WRANGLER_OPTS,
      hostname: 'www.example.com',
      zoneId: 'zone_123',
    })
    expect(toml).toContain('workers_dev = false')
    expect(toml).not.toContain('[[routes]]')
    expect(toml).not.toMatch(/^pattern\s*=/m)
    expect(toml).not.toMatch(/^zone_id\s*=/m)
    expect(toml).toContain('www.example.com/*')
    expect(toml).toContain('Target zone id: "zone_123"')
    expect(toml).toContain('Set the route Request limit failure mode to Fail open')
    expect(toml).toContain('Wrangler cannot configure this route toggle')
  })

  it('keeps routing dashboard-managed when zoneId is omitted', () => {
    const toml = generateWranglerToml(BASE_WRANGLER_OPTS)
    expect(toml).toContain('workers_dev = false')
    expect(toml).not.toContain('[[routes]]')
    expect(toml).toContain('example.com/*')
    expect(toml).toContain('Target zone id was not provided')
    expect(toml).not.toContain('wrangler route add')
  })

  it('emits a Queue producer binding without ingest vars or direct-push secrets', () => {
    const toml = generateWranglerToml(QUEUE_WRANGLER_OPTS)
    expect(toml).toContain('CANONRY_DELIVERY_MODE = "queue-pull"')
    expect(toml).toContain('[[queues.producers]]')
    expect(toml).toContain('queue = "canonry-traffic-src_queue123"')
    expect(toml).toContain(`binding = "${CLOUDFLARE_WORKER_BINDINGS.trafficQueue}"`)
    expect(toml).not.toContain('CANONRY_INGEST_URL')
    expect(toml).not.toContain('[secrets]')
    for (const binding of CLOUDFLARE_DIRECT_PUSH_SECRET_BINDINGS) {
      expect(toml).not.toContain(binding)
    }
  })
})
