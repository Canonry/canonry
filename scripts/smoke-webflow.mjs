/**
 * Run with node --import tsx scripts/smoke-webflow.mjs after pnpm build:cli.
 * Supply WEBFLOW_TEST_SITE_ID and WEBFLOW_TEST_TOKEN for a dedicated test site.
 * Use a disposable collection with a reference field. Only opt in to field creation for a new test collection.
 * Remote requests read Webflow and the selected staging pages. All connections live in an isolated HOME.
 */
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'
import { spawn, spawnSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createWebflowClient, WebflowApiError } from '../packages/integration-webflow/src/index.js'
import { createGuardedFetch } from '../packages/api-routes/src/guarded-fetch.js'
import { apiKeys, createClient, gscSearchData, runs, schedules, siteCrawlAttempts, siteCrawlEdges, siteCrawlPages, siteCrawlSnapshots } from '../packages/db/src/index.js'
import { smokeWebflowDrafts } from './smoke-webflow-drafts.mjs'
import { smokeWebflowRelease } from './smoke-webflow-release.mjs'
import { smokeWebflowAssets } from './smoke-webflow-assets.mjs'
import { seedSentimentSmoke } from './sentiment-smoke-seed.js'

const { WEBFLOW_TEST_SITE_ID: siteId, WEBFLOW_TEST_TOKEN: token } = process.env
if (!siteId || !token) throw new Error('Supply WEBFLOW_TEST_SITE_ID and WEBFLOW_TEST_TOKEN for an isolated Webflow site.')
const phase = process.env.WEBFLOW_SMOKE_PHASE ?? 'reads'
const phases = ['reads', 'draft', 'metadata', 'schema', 'assets', 'release', 'controlled-diff']
assert(phases.includes(phase), 'Select an available WEBFLOW_SMOKE_PHASE')
const root = process.env.WEBFLOW_SMOKE_PACKAGE_ROOT || fileURLToPath(new URL('../packages/canonry/', import.meta.url))
const require = createRequire(join(root, 'package.json'))
const { Client, StreamableHTTPClientTransport } = await import(pathToFileURL(require.resolve('@modelcontextprotocol/client')).href)
const { StdioClientTransport } = await import(pathToFileURL(require.resolve('@modelcontextprotocol/client/stdio')).href)
const home = await mkdtemp(join(tmpdir(), 'canonry-webflow-'))
const database = join(home, 'site.db')
const config = join(home, 'config.yaml')
const env = {
  PATH: process.env.PATH, HOME: home, CANONRY_CONFIG_DIR: home, CI: 'true',
  CANONRY_TELEMETRY_DISABLED: '1', CANONRY_NO_AUTO_SKILLS_SYNC: '1', CANONRY_DISABLE_UPDATE_CHECK: '1',
}
const keys = Object.fromEntries(['admin', 'read', 'live', 'scoped'].map(name => [name, 'cnry_' + randomBytes(24).toString('hex')]))
const clients = []
let server
let base
let logs = ''
let stage = 'setup'
const capture = chunk => { logs += String(chunk) }
function safe(value) {
  assert(!JSON.stringify(value).includes(token), 'Webflow credential in output')
}
async function stop() {
  await Promise.all(clients.splice(0).map(client => client.close()))
  if (server && server.exitCode === null && server.signalCode === null) {
    const exit = once(server, 'exit')
    server.kill('SIGTERM')
    const timer = setTimeout(() => server.kill('SIGKILL'), 10000)
    try { await exit } finally { clearTimeout(timer) }
  }
  safe(logs)
}
async function restart() {
  await stop()
  server = spawn(process.execPath, [join(root, 'bin/canonry.mjs'), 'serve', '--host', '127.0.0.1', '--port', new URL(base).port], {
    cwd: home, env, stdio: ['ignore', 'pipe', 'pipe'],
  })
  server.stdout.on('data', capture)
  server.stderr.on('data', capture)
  for (let attempt = 0; attempt < 120 && server.exitCode === null; attempt++) {
    if (await fetch(base + '/health', { signal: AbortSignal.timeout(2000) }).then(r => r.ok).catch(() => false)) return
    await wait(250)
  }
  throw new Error('Isolated server failed readiness')
}
const knownUploadCodes = new Set([
  'VALIDATION_ERROR', 'CLI_USAGE_ERROR', 'CLI_SYSTEM_ERROR', 'CLI_ERROR',
  'FORBIDDEN', 'AUTH_REQUIRED', 'PROVIDER_AUTH_ERROR', 'PROVIDER_RATE_LIMITED',
  'PROVIDER_ERROR', 'API_ERROR', 'CONNECTION_ERROR', 'NOT_FOUND',
  'OPERATION_IN_PROGRESS', 'INTEGRATION_NOT_CONNECTED', 'UNKNOWN_OUTCOME',
])
const knownUploadKinds = new Set(['auth', 'scope', 'validation', 'not_found', 'conflict', 'rate_limited', 'unknown_outcome', 'upstream'])
const uploadFragments = [
  ['Use a readable JPEG, PNG or WebP file', 'local-file'],
  ['valid image and filename', 'local-image-validation'],
  ['properly named JPEG, PNG or WebP', 'server-image-validation'],
  ['4 MB limit', 'server-size-limit'],
  ['asset identity', 'metadata-identity'],
  ['approved asset storage', 'signed-target'],
  ['storage upload could not be confirmed', 'storage-transport'],
  ['storage rejected the upload', 'storage-status'],
  ['read-back did not match', 'asset-readback'],
  ['could not be downloaded', 'cdn-transport'],
  ['image MD5', 'byte-verification'],
  ['requested library alt', 'library-alt-readback'],
  ['site credential', 'credential-in-input'],
]

function uploadDiagnostic(stderr, exitCode) {
  let error
  for (const line of stderr.split('\n')) {
    if (!line.startsWith('{')) continue
    try {
      const parsed = JSON.parse(line)
      if (parsed && parsed.error && typeof parsed.error === 'object') error = parsed.error
    } catch {
      // Skip non-JSON lines and never print raw child output.
    }
  }
  const details = error?.details
  const status = value => Number.isInteger(value) && value >= 400 && value <= 599 ? value : null
  const targetChecks = {}
  for (const key of ['secureUrl', 'recognizedEndpoint', 'approvedBucket', 'bucketRoot', 'bucketFieldMatches',
    'hasMetadataKey', 'siteScopedKey', 'objectKeyMatches', 'formWithinLimits', 'secretFree']) {
    if (typeof details?.targetChecks?.[key] === 'boolean') targetChecks[key] = details.targetChecks[key]
  }
  const message = typeof error?.message === 'string' ? error.message : ''
  return {
    stage: 'verified staging asset upload',
    exitCode: [0, 1, 2].includes(exitCode) ? exitCode : null,
    code: knownUploadCodes.has(error?.code) ? error.code : 'UNCLASSIFIED',
    kind: knownUploadKinds.has(details?.kind) ? details.kind : null,
    httpStatus: status(details?.httpStatus),
    upstreamStatus: status(details?.upstreamStatus),
    targetChecks,
    category: uploadFragments.find(([fragment]) => message.includes(fragment))?.[1] ?? 'unclassified',
  }
}

function cli(args, source, expectedStatus = 0) {
  const r = spawnSync(process.execPath, [join(root, 'bin/canonry.mjs'), ...args, '--format', 'json'], {
    cwd: home, encoding: 'utf8', timeout: 90000, maxBuffer: 8 * 1024 * 1024,
    env: source === 'env' ? { ...env, WEBFLOW_TEST_TOKEN: token } : env,
    input: source === 'stdin' ? token + '\r\n' : '',
  })
  safe(r.stdout + r.stderr)
  if (r.status !== 0 && args[0] === 'webflow' && args[1] === 'upload-asset') {
    console.error('Webflow upload failure', JSON.stringify(uploadDiagnostic(r.stderr ?? '', r.status)))
  }
  if (expectedStatus === null) {
    assert([0, 1, 2].includes(r.status), 'CLI did not terminate normally')
    return { code: r.status, receipt: JSON.parse(r.stdout) }
  }
  if (r.status !== expectedStatus) {
    const { code, httpStatus, upstreamStatus, kind } = uploadDiagnostic(r.stderr ?? '', r.status)
    console.error('Unexpected CLI result', r.status, code, httpStatus, upstreamStatus, kind)
  }
  assert.equal(r.status, expectedStatus, 'CLI failed for ' + args.slice(0, 2).join(' '))
  return JSON.parse(r.stdout)
}
async function api(project, path, key = keys.admin, expected = 200) {
  const response = await fetch(base + '/api/v1/projects/' + project + '/webflow/' + path, {
    signal: AbortSignal.timeout(90000), headers: {
      authorization: 'Bearer ' + key, ...(env.CANONRY_STORED_ONLY && { 'x-canonry-stored-only': '1' }),
    },
  })
  const body = await response.text()
  safe(body)
  if (response.status !== expected) {
    const code = JSON.parse(body).error?.code
    console.error('Unexpected API status', response.status, 'expected', expected,
      typeof code === 'string' && /^[A-Z_]{1,48}$/.test(code) ? code : 'unknown')
  }
  assert.equal(response.status, expected)
  return JSON.parse(body)
}
async function mcp(kind) {
  const transport = kind === 'stdio'
    ? new StdioClientTransport({ command: process.execPath, args: [join(root, 'bin/canonry-mcp.mjs'), '--eager'], cwd: home, env, stderr: 'pipe' })
    : new StreamableHTTPClientTransport(new URL(base + '/api/v1/mcp' + (kind === 'stored' ? '/readonly' : '')), {
        requestInit: { headers: { authorization: 'Bearer ' + keys.admin } },
      })
  transport.stderr?.on('data', capture)
  const client = new Client({ name: 'webflow-smoke', version: '1' }, { versionNegotiation: { mode: 'legacy' } })
  clients.push(client)
  await client.connect(transport)
  return client
}
async function tool(client, name, args) {
  const result = await client.callTool({ name: 'canonry_webflow_' + name, arguments: args }, { timeout: 120000 })
  safe(result)
  assert(!result.isError, 'MCP failed for ' + name)
  return result.structuredContent
}
function stable(value) {
  const clone = { ...value }
  delete clone.lastReadAt
  delete clone.updatedAt
  return clone
}
async function onboard(stdio, hosted) {
  stage = 'onboarding preview and field identity'
  const collection = process.env.WEBFLOW_TEST_COLLECTION || 'canonry-test-posts'
  const options = { project: 'simple', collection }
  const args = ['webflow', 'onboard', 'simple', '--collection', collection]
  const preview = await api('simple', 'onboard?' + new URLSearchParams({ collection }))
  assert.equal(preview.status, 'ready')
  assert.deepEqual(preview.createdFields, [])
  assert.equal(preview.templateBinding, 'unverified')
  assert.deepEqual(cli(args), preview)
  for (const client of [stdio, hosted]) assert.deepEqual(await tool(client, 'onboard', options), preview)
  const ids = plan => plan.fields.map(field => field.id).sort()
  const fieldIds = ids(preview)
  assert.deepEqual(ids(cli(args)), fieldIds)
  const addReference = preview.fieldsToCreate.length > 0
  if (addReference) {
    assert.deepEqual(preview.fieldsToCreate.map(field => field.field), ['reference'])
    assert.equal(process.env.WEBFLOW_TEST_ALLOW_FIELD_CREATION, '1', 'Allow field creation on a disposable collection only')
  }
  stage = 'explicit onboarding and idempotent apply'
  const first = cli([...args, '--apply'])
  assert.equal(first.status, 'applied')
  assert.equal(first.createdFields.length, addReference ? 1 : 0)
  const second = cli([...args, '--apply'])
  assert.equal(second.status, 'applied')
  assert.deepEqual(second.createdFields, [])
  assert.deepEqual(ids(second), [...fieldIds, ...first.createdFields.map(field => field.id)].sort())
  for (const field of ['title', 'slug', 'body', 'reference']) {
    const entry = second.mappings.find(row => row.field === field)
    assert.equal(entry?.status, 'confirmed')
    assert.ok(ids(second).includes(entry.target.id))
  }
  stage = 'onboarding after restart'
  await restart()
  assert.equal((await api('simple', 'status')).mappedCollection, preview.collection.id)
  assert.equal((await api('advanced', 'status')).mappedCollection, null)
  assert.deepEqual(ids(cli(args)), ids(second))
  console.log('PASS onboarding preview, field identities, two applies and restart. Fields added', first.createdFields.length)
}

async function inspectSeo(stdio, hosted, inventory, pair, host) {
  stage = 'published article and homepage selection'
  const article = inventory.rows.find(row => row.kind === 'cms' && row.id === pair.live?.id)
  const advanced = await api('advanced', 'inventory?' + new URLSearchParams({ host }))
  const rootPage = advanced.rows.find(row => row.kind === 'page' && row.url === 'https://' + host + '/')
  assert.ok(article && rootPage, 'Use a published test collection with a bound template and a homepage')
  const simpleHome = inventory.rows.find(row => row.kind === 'page' && row.id === rootPage.id)
  assert.ok(simpleHome)
  assert.notEqual(simpleHome.identity, rootPage.identity)
  const direct = createGuardedFetch({ honorErrorRedirect: true })
  for (const [project, row] of [['simple', article], ['advanced', rootPage]]) {
    stage = 'independent public response for ' + row.kind
    await reserveReadBudget(65)
    assert.equal(new URL(row.url).hostname, host)
    const response = await direct(row.url, { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(20000) })
    assert.equal(response.status, 200)
    const html = await response.text()
    const document = new JSDOM(html).window.document
    const title = document.title
    document.defaultView.close()
    assert.ok(title)
    stage = 'public HTML and editor comparison for ' + row.kind
    const include = row.kind === 'cms' ? 'source,public,crawl' : 'metadata,links,images,content'
    const options = { url: row.url, include, limit: 10 }
    const apiPath = 'seo-page?' + new URLSearchParams(options)
    const report = await api(project, apiPath)
    assert.equal(report.identity, row.identity)
    assert.equal(report.publicHtml.transport.status, 200)
    assert.equal(report.publicTitle, title)
    assert.equal(report.publicHtml.transport.contentHash, createHash('sha256').update(html).digest('hex'))
    for (const finding of report.findings) {
      assert(finding.evidenceIds.length > 0, 'Every SEO finding needs source evidence')
      if (finding.evidenceIds.includes(report.publicHtml.transport.contentHash)) {
        assert.equal(report.publicHtml.transport.coverage, 'complete')
        console.log('PASS document evidence for', row.kind, finding.code)
      }
    }
    if (row.kind === 'cms') {
      assert.equal(report.editorTitle, pair.staged.name)
      assert.equal(report.liveTitle, pair.live.name)
      assert.deepEqual(report.source.staged.fieldData, pair.staged.fieldData)
      assert.deepEqual(report.source.live.fieldData, pair.live.fieldData)
      assert.ok(report.publicHtml.headings.some(heading => heading.level === 1 && heading.text === pair.live.name))
      if (pair.live.name !== pair.staged.name) {
        assert.ok(report.source.differences.some(entry => entry.field === 'name'))
        assert.ok(!html.includes(pair.staged.name))
      }
      assert.equal(new URL(row.url).pathname.split('/').at(-1), pair.live.slug)
    }
    stage = 'SEO transport parity for ' + row.kind
    const select = report => [report.identity, report.editorTitle, report.liveTitle, report.publicTitle, report.publicHtml?.metadata,
      report.publicHtml?.headings, report.publicHtml?.links, report.publicHtml?.images, report.findings]
    const cliReport = cli(['webflow', 'seo-page', project, '--url', row.url, '--include', include, '--limit', '10'])
    assert.deepEqual(select(cliReport), select(report))
    for (const client of [stdio, hosted]) {
      const observed = await tool(client, 'seo_page', { project, ...options })
      assert.deepEqual(select(observed), select(report))
    }
    if (report.nextCursor) {
      const more = await api(project, apiPath + '&cursor=' + encodeURIComponent(report.nextCursor))
      assert.equal(more.revision, report.revision)
      assert.ok(more.returned > 0)
      const prior = new Set(report.publicHtml.links.map(link => link.id))
      assert.ok(more.publicHtml.links.every(link => !prior.has(link.id)))
    }
    const compact = await api(project, 'seo-page?' + new URLSearchParams({ host, id: row.identity }))
    assert.equal(compact.publicHtml, null)
    assert.equal(compact.identity, row.identity)
    console.log('PASS SEO', row.kind, 'public response, title, identity, content and transport parity. Staged title differs',
      row.kind === 'cms' && report.editorTitle !== report.liveTitle)
  }
}

async function syncSnapshot(project, host, client) {
  stage = project + ' live snapshot collection'
  let resume
  for (let attempt = 0; attempt < 10; attempt++) {
    const result = client
      ? await tool(client, 'sync', { project, host, full: true, ...(resume && { resume }) })
      : cli(['webflow', 'sync', project, '--host', host, '--full', ...(resume ? ['--resume', resume] : [])])
    if (!result.resume) {
      assert.equal(result.snapshot.status, 'completed')
      assert.equal(result.snapshot.catalogComplete, true)
      assert.equal(result.snapshot.seen, result.snapshot.total)
      assert(result.snapshot.seen > 0)
      return result.snapshot.id
    }
    resume = result.resume
    const delay = result.retryAt ? Date.parse(result.retryAt) - Date.now() : 0
    assert(delay < 120000, 'Provider asked for a long pause')
    if (delay > 0) await wait(delay + 100)
  }
  throw new Error('Snapshot collection exceeded the test request budget')
}

// Restrict the isolated server, CLI and stdio MCP processes to loopback during replay.
// Count attempts even when the application catches the resulting error.
async function offlineReplay(stdio, hosted, inventory, pair, host, controlled) {
  const before = controlled?.before.snapshot ?? await syncSnapshot('simple', host)
  const after = controlled?.after.snapshot ?? await syncSnapshot('simple', host, hosted)
  const other = await syncSnapshot('advanced', host, stdio)
  assert.notEqual(before, after)
  const article = controlled?.after ?? inventory.rows.find(row => row.kind === 'cms' && row.id === pair.live.id)
  assert(article && article.url)
  const guard = join(home, 'loopback-only.mjs')
  const attempts = join(home, 'attempts')
  await writeFile(attempts, '')
  await writeFile(guard, `
    import { appendFileSync } from 'node:fs'
    import { Socket } from 'node:net'
    import dns from 'node:dns'
    import { syncBuiltinESMExports } from 'node:module'
    const allow = host => {
      if (['127.0.0.1', '::1', 'localhost'].includes(host)) return
      appendFileSync(new URL('./attempts', import.meta.url), '!')
      throw new Error('External network disabled during stored replay')
    }
    const connect = Socket.prototype.connect
    Socket.prototype.connect = function (...args) {
      const [target, host] = Array.isArray(args[0]) ? args[0] : args
      allow(typeof target === 'object' ? target.host : host)
      return connect.apply(this, args)
    }
    for (const api of [dns, dns.promises]) {
      for (const name of Object.keys(api).filter(key => key === 'lookup' || key.startsWith('resolve'))) {
        const original = api[name]
        api[name] = function (host, ...args) {
          allow(host)
          return original.call(this, host, ...args)
        }
      }
    }
    syncBuiltinESMExports()
    appendFileSync(new URL('./guard-loaded', import.meta.url), '1')
  `)
  stage = 'isolated server restart without external network'
  env.NODE_OPTIONS = '--import=' + pathToFileURL(guard).href
  await restart()
  env.CANONRY_STORED_ONLY = '1'
  const readers = [await mcp('stdio'), await mcp('stored')]
  async function compare(project, command, options) {
    stage = 'offline ' + project + ' ' + command + (options.url ? ' article' : '')
    const flags = Object.entries(options).flatMap(([k, v]) => ['--' + k, String(v)])
    const record = await api(project, command + '?' + new URLSearchParams(options), keys.read)
    assert.deepEqual(cli(['webflow', command, project, ...flags]), record)
    for (const reader of readers) {
      assert.deepEqual(await tool(reader, command.replace('-', '_'), { project, ...options }), record)
    }
    return record
  }
  const list = await compare('simple', 'seo-context', { snapshot: after, host, limit: 1 })
  if (!controlled) assert.equal(list.total, inventory.total)
  assert.ok(list.nextCursor)
  await api('advanced', 'seo-context?' + new URLSearchParams({ host, cursor: list.nextCursor }), keys.read, 404)
  await api('advanced', 'seo-context?snapshot=' + after, keys.read, 404)
  const detail = await compare('simple', 'seo-context', {
    snapshot: after, url: article.url, include: ['metadata', 'content', 'links', 'assets', 'schema', 'signals'],
  })
  assert.equal(detail.urlMatch.state, 'exact')
  assert.equal(detail.rows.length, 1)
  const [saved] = detail.rows
  assert.equal(controlled ? saved.resourceId : saved.identity, controlled ? article.itemId : article.identity)
  assert.equal(saved.authoredUrl, article.url)
  assert.equal(saved.publicEvidence.transport.status, 200)
  if (!controlled) assert(saved.publicEvidence.headings.some(h => h.level === 1 && h.text === pair.live.name))
  assert(!JSON.stringify(detail).includes('"fieldData"'))
  if (!controlled && pair.staged.name !== pair.live.name) assert(!JSON.stringify(detail).includes(pair.staged.name))
  const changes = await compare('simple', 'changes', { since: before, snapshot: after })
  assert.equal(changes.removalsMeasured, true)
  if (controlled) {
    assert.equal(changes.total, 1)
    const [change] = changes.rows
    assert.equal(change.identity, saved.identity)
    assert.equal(change.kind, 'changed')
    assert.equal(change.oldUrl, change.newUrl)
    assert.equal(change.publicationChanged, false)
    const oldDetail = await compare('simple', 'seo-context', { snapshot: before, url: article.url, include: ['content'] })
    const [old] = oldDetail.rows
    const oldText = old.publicEvidence.content.find(row => row.text.includes(controlled.before.marker))
    const newText = saved.publicEvidence.content.find(row => row.text.includes(controlled.after.marker))
    assert(oldText && newText, 'Recover both controlled passages from stored evidence')
    const textChange = change.fields.find(field => field.field === 'text')
    assert(textChange?.oldEvidenceIds.includes(oldText.id) && textChange.newEvidenceIds.includes(newText.id))
    assert.equal(change.oldObservationId, old.id)
    assert.equal(change.newObservationId, saved.id)
    assert(saved.signals.crawl.incoming.some(link => link.id === 'fixture-inbound' && link.anchors.includes('canned test link')))
    assert.equal(saved.signals.crawl.coverage.sourceAt, controlled.sources.observedAt)
    const query = saved.signals.search.rows.find(row => row.id === 'fixture-query')
    assert.equal(query?.runId, 'fixture-gsc')
    assert.equal(query?.date, controlled.sources.day)
    assert.equal(query?.syncedAt, controlled.sources.observedAt)
    assert.equal(saved.signals.analytics.coverage.state, 'unavailable')
    console.log('PASS controlled offline diff with passage evidence IDs, fixture joins and unavailable analytics')
  } else {
    assert.equal(changes.total, 0)
  }
  const advanced = await compare('advanced', 'seo-context', { snapshot: other, host, limit: 1 })
  if (!controlled) assert.equal(advanced.total, list.total)
  assert.notEqual(advanced.snapshot.projectId, list.snapshot.projectId)
  await stop()
  assert((await readFile(join(home, 'guard-loaded'), 'utf8')).length >= 6)
  assert.equal(await readFile(attempts, 'utf8'), '')
  delete env.NODE_OPTIONS
  delete env.CANONRY_STORED_ONLY
  await restart()
  console.log('PASS offline inventory and article replay, cross-project denial, and zero external network attempts')
}

// This mode changes configuration on two explicitly designated disposable pages.
// Set the confirmation equal to the site ID and supply the dedicated staging
// short name and two page IDs. The default smoke performs read-only provider work.
async function inspectPageMetadata(stdio, hosted) {
  stage = 'metadata staging admission'
  const confirmation = process.env.WEBFLOW_META_SMOKE_ALLOW_WRITE
  const shortName = process.env.WEBFLOW_META_SMOKE_SHORT_NAME
  const ids = process.env.WEBFLOW_META_SMOKE_PAGE_IDS?.split(',') ?? []
  assert.equal(confirmation, siteId, 'Confirm this exact dedicated Webflow site ID')
  assert.equal(ids.length, 2, 'Name exactly two dedicated staging page IDs')
  assert(new Set(ids).size === 2 && ids.every(id => /^[\da-f]{24}$/i.test(id)), 'Use two distinct site page IDs')
  const provider = createWebflowClient({ siteId, token, fetchImpl: createGuardedFetch({ honorErrorRedirect: true }) })
  const site = await provider.getSite()
  assert(site.id === siteId && shortName && site.shortName === shortName, 'Dedicated staging site identity must match')
  assert.equal(site.customDomains?.length ?? 0, 0, 'The isolated staging site must not have custom domains')
  const listed = await provider.listPages()
  assert(ids.every(id => listed.rows.some(page => page.id === id && !page.collectionId && !page.isBranch && !page.archived)), 'Use standard staging pages in this site')
  const stagingHost = shortName + '.webflow.io'
  const originals = await Promise.all(ids.map(id => provider.getPage(id)))
  assert(originals.every(page => page.seo?.title && page.lastUpdated), 'Use staging pages with existing SEO titles and revisions')
  const secondaryId = site.locales?.secondary?.find(locale => locale.enabled !== false)?.id
  const secondary = secondaryId ? await Promise.all(ids.map(id => provider.getPage(id, secondaryId))) : null
  if (secondary) for (const [index, page] of secondary.entries()) {
    assert(page.seo?.title && page.seo.title !== originals[index].seo.title,
      'Use explicit, distinct secondary-locale SEO titles for the staging smoke')
  }
  const marker = 'Canonry disposable metadata smoke ' + randomBytes(6).toString('hex')
  const project = 'simple'
  stage = 'metadata preview parity'
  const page = { page: ids[0], host: stagingHost, seoTitle: marker }
  const preview = cli(['webflow', 'set-meta', project, page.page, '--host', stagingHost, '--seo-title', marker, '--dry-run'])
  assert.equal(preview.rows[0].before.seoTitle, originals[0].seo.title)
  assert.equal(preview.rows[0].proposed.seoTitle, marker)
  for (const client of [stdio, hosted]) {
    const report = await tool(client, 'page_meta_preview', { project, pages: [page] })
    assert.deepEqual(report.rows[0].proposed, preview.rows[0].proposed)
  }
  assert.equal((await provider.getPage(ids[0])).seo?.title, originals[0].seo.title)

  try {
    stage = 'mixed-success staging metadata update'
    const batch = join(home, 'metadata-smoke.json')
    await writeFile(batch, JSON.stringify([
      { ...page, expectedLastUpdated: originals[0].lastUpdated },
      { page: 'absent-' + randomBytes(8).toString('hex'), seoTitle: marker },
      { ...page, page: ids[1], expectedLastUpdated: originals[1].lastUpdated },
    ]), { mode: 0o600 })
    const { code, receipt } = cli(['webflow', 'set-meta', project, '--from', batch], undefined, null)
    const statuses = receipt.rows.map(row => row.status)
    if (statuses[0] === 'scope' && statuses[2] === 'scope') {
      assert.equal(code, 1)
      console.log('BLOCKED staging writes. Webflow denied pages:write. Metadata previews passed.')
      return
    }
    assert.equal(code, 1)
    assert.deepEqual(statuses, ['updated', 'not_found', 'updated'])
    for (const [index, id] of ids.entries()) {
      const configured = await provider.getPage(id)
      assert.equal(configured.seo.title, marker)
      assert.equal(configured.seo.description, originals[index].seo.description)
      const originalOg = originals[index].openGraph
      const configuredOg = configured.openGraph
      for (const field of ['titleCopied', 'descriptionCopied', 'imageUrl', 'imageAssetId']) {
        assert.equal(configuredOg?.[field], originalOg?.[field])
      }
      if (!originalOg?.titleCopied) assert.equal(configuredOg?.title, originalOg?.title)
      if (!originalOg?.descriptionCopied) assert.equal(configuredOg?.description, originalOg?.description)
      const row = receipt.rows[index * 2]
      assert.equal(row.publication, 'may_require_designer_publish')
      if (row.publicMetadata?.status === 200) {
        assert(row.publicMetadata.declarations.every(declaration => declaration.value !== marker),
          'The smoke did not publish the staging SEO title')
      }
      if (secondary) assert.deepEqual((await provider.getPage(id, secondaryId)).seo, secondary[index].seo)
    }
    console.log('PASS staging metadata. PUT without localeId changed primary configuration. Secondary locale', secondary ? 'unchanged' : 'unavailable')
  } finally {
    const previousStage = stage
    stage = 'restore disposable staging SEO titles'
    const restored = await Promise.allSettled(ids.map(async (id, index) => {
      const current = await provider.getPage(id)
      if (current.seo?.title === marker) {
        cli(['webflow', 'set-meta', project, id, '--seo-title', originals[index].seo.title,
          '--expected-last-updated', current.lastUpdated])
      }
      const verified = await provider.getPage(id)
      assert.deepEqual(verified.seo, originals[index].seo, 'Staging SEO restoration was not verified')
      assert.deepEqual(verified.openGraph, originals[index].openGraph, 'Staging Open Graph restoration was not verified')
      if (secondary) assert.deepEqual((await provider.getPage(id, secondaryId)).seo, secondary[index].seo)
    }))
    assert(restored.every(result => result.status === 'fulfilled'), 'Check both staging pages. Metadata restoration was not verified.')
    stage = previousStage
  }
}

async function readInventory(stdio, hosted) {
  stage = 'independent Webflow reads'
  const provider = createWebflowClient({ siteId, token, fetchImpl: createGuardedFetch({ honorErrorRedirect: true }) })
  const site = await provider.getSite()
  assert.equal(site.id, siteId)
  const host = site.shortName + '.webflow.io'
  const pages = await provider.listPages()
  const homePage = pages.rows.find(page => page.publishedPath === '/' && !page.collectionId)
  assert.ok(homePage)
  const dom = await provider.getPageContent(homePage.id)
  assert.equal(dom.truncated, false)
  const collections = await provider.listCollections()
  const collection = collections.rows.find(c => c.slug === (process.env.WEBFLOW_TEST_COLLECTION || 'canonry-test-posts'))
  assert.ok(collection)
  const items = await provider.listItems(collection.id)
  const item = items.rows.find(i => i.lastPublished) ?? items.rows[0]
  assert.ok(item)
  const assets = await provider.listAssets()
  const sortedIds = rows => rows.map(row => row.id).sort()
  const project = 'simple'
  stage = 'page list and protected cursor'
  const first = await api(project, 'pages?' + new URLSearchParams({ host, limit: '2' }))
  const all = [...first.rows]
  assert.equal(first.total, pages.total)
  if (first.nextCursor) {
    stage = 'cross-project cursor refusal'
    await api('advanced', 'pages?' + new URLSearchParams({ host, cursor: first.nextCursor }), keys.admin, 400)
  }
  stage = 'page continuation'
  let cursor = first.nextCursor
  while (cursor) {
    const rest = cli(['webflow', 'pages', project, '--host', host, '--cursor', cursor])
    all.push(...rest.rows)
    assert.ok(all.length <= pages.total)
    cursor = rest.nextCursor
  }
  assert.deepEqual(sortedIds(all), sortedIds(pages.rows))
  assert.equal(all.find(row => row.id === homePage.id).url, 'https://' + host + '/')
  stage = 'page detail across four transports'
  const limit = Math.max(1, Math.min(20, Math.floor(dom.total / 2)))
  const params = { project, pageId: homePage.id, limit }
  const firstDetail = await api(project, 'pages/' + homePage.id + '?limit=' + limit)
  const detail = cli(['webflow', 'page', project, homePage.id, '--limit', String(limit)])
  assert.deepEqual(detail.nodes, firstDetail.nodes)
  for (const client of [stdio, hosted]) {
    const response = await tool(client, 'page', params)
    assert.deepEqual(response.nodes, firstDetail.nodes)
    assert.equal(response.revision, firstDetail.revision)
  }
  const nodes = [...detail.nodes]
  cursor = detail.nextCursor
  while (cursor) {
    const more = await api(project, 'pages/' + homePage.id + '?' + new URLSearchParams({ cursor }))
    assert.equal(more.revision, firstDetail.revision)
    assert.ok(more.nodes.length && nodes.length + more.nodes.length <= dom.total)
    nodes.push(...more.nodes)
    cursor = more.nextCursor
  }
  assert.deepEqual(nodes.map(node => node.id), dom.nodes.map(node => node.id))
  for (const [index, node] of dom.nodes.entries()) {
    if (node.type === 'text') assert.deepEqual(nodes[index].text, node.text)
    if (node.type === 'image') assert.deepEqual(nodes[index].image, node.image)
  }
  if (dom.nodes.some(node => node.type === 'component-instance')) {
    stage = 'component provenance'
    const expanded = await api(project, 'pages/' + homePage.id + '?include=components&limit=100')
    assert.ok(expanded.components.some(entry => entry.instancePath.length && entry.coverage === 'complete'))
  }
  stage = 'CMS and asset provenance'
  const list = await tool(stdio, 'collections', { project })
  assert.deepEqual(sortedIds(list.rows), sortedIds(collections.rows))
  const fields = list.rows.find(c => c.id === collection.id).fields
  assert.deepEqual(sortedIds(fields), sortedIds((await provider.getCollection(collection.id)).fields))
  const staged = cli(['webflow', 'items', project, '--collection', collection.slug, '--source', 'staged'])
  assert.deepEqual(sortedIds(staged.rows), sortedIds(items.rows))
  const pair = await tool(hosted, 'item', { project, collection: collection.id, itemId: item.id, source: 'both' })
  assert.deepEqual(pair.staged.fieldData, item.fieldData)
  try {
    const live = await provider.getLiveItem(collection.id, item.id)
    assert.deepEqual(pair.live.fieldData, live.fieldData)
    assert.equal(pair.live.lastPublished, live.lastPublished)
  } catch (failure) {
    if (!(failure instanceof WebflowApiError) || ![404, 409].includes(failure.status)) throw failure
    assert.equal(pair.live, null)
    assert.equal(pair.liveState, failure.status === 409 ? 'unpublished' : 'missing')
  }
  const media = await tool(stdio, 'assets', { project: 'advanced', limit: 100 })
  assert.deepEqual(sortedIds(media.rows), sortedIds(assets.rows))
  stage = 'public URL inventory'
  const inventory = await tool(hosted, 'inventory', { project, host })
  assert.ok(inventory.rows.some(row => row.id === homePage.id && row.url === 'https://' + host + '/'))
  if (!pair.live) assert.ok(!inventory.rows.some(row => row.id === item.id))
  for (const page of pages.rows.filter(p => p.draft || p.archived || p.collectionId || p.isBranch || ['401', '404'].includes(p.slug))) {
    assert.ok(!inventory.rows.some(row => row.id === page.id))
  }
  await api(project, 'pages', keys.read, 403)
  await api(project, 'pages?limit=1', keys.live)
  const localizedUrl = process.env.WEBFLOW_TEST_LOCALIZED_ARTICLE_URL
  if (localizedUrl) {
    const expectedLocale = process.env.WEBFLOW_TEST_LOCALIZED_SITE_LOCALE_ID
    assert(expectedLocale, 'Name the localized fixture’s exact site locale ID')
    const article = await api(project, 'seo-page?' + new URLSearchParams({ url: localizedUrl, localeId: expectedLocale, include: 'source,public,metadata,images,links' }), keys.live)
    assert.equal(article.localeId, expectedLocale)
    assert.equal(article.kind, 'cms')
    assert.equal(article.url, localizedUrl)
    assert.equal(article.publicHtml?.transport.status, 200)
    const findingCode = process.env.WEBFLOW_TEST_SEO_FINDING_CODE
    if (findingCode) {
      const evidence = article.findings.find(row => row.code === findingCode)
      assert(evidence?.evidenceIds.length, 'The controlled SEO issue must refer to recorded evidence IDs')
    }
    assert(article.source?.staged, 'Collect the localized staged source separately')
    console.log('PASS scoped read-only token returned the localized CMS and public observation')
  }
  await inspectSeo(stdio, hosted, inventory, pair, host)
  await reserveReadBudget(25)
  await offlineReplay(stdio, hosted, inventory, pair, host)
  console.log('PASS Webflow parity. Pages', pages.total, 'DOM nodes', nodes.length, 'assets', assets.total,
    'staged items', items.total, 'CMS live state', pair.liveState, 'link candidates', inventory.total)
}

async function smokeSchema(stdio, hosted) {
  stage = 'schema staging admission'
  const expected = process.env.WEBFLOW_SCHEMA_SMOKE
  const collection = process.env.WEBFLOW_TEST_COLLECTION
  assert(['missing', 'matched'].includes(expected) && collection)
  assert.equal(process.env.WEBFLOW_TEST_ALLOW_SCHEMA_WRITES, siteId)
  const provider = createWebflowClient({ siteId, token, fetchImpl: createGuardedFetch({ honorErrorRedirect: true }) })
  const site = await provider.getSite()
  assert.equal(site.id, siteId)
  assert.equal(site.shortName, process.env.WEBFLOW_TEST_STAGING_SHORT_NAME)
  assert.equal(site.customDomains?.length ?? 0, 0)
  const project = 'simple'
  const host = site.shortName + '.webflow.io'
  stage = 'structured data mapping'
  const args = ['webflow', 'onboard', project, '--collection', collection, '--structured-data']
  const plan = cli(args)
  assert.equal(plan.status, 'ready')
  assert(plan.fieldsToCreate.every(entry => entry.field === 'structuredData'))
  const mapped = cli([...args, '--apply'])
  const field = mapped.mappings.find(row => row.field === 'structuredData').target.slug
  const reference = 'canonry-jsonld-' + randomBytes(7).toString('hex')
  const graph = { '@context': 'https://schema.org', '@type': 'BlogPosting', '@id': '#post',
    headline: 'Disposable schema article', description: 'Keep </script> inside a single inert JSON string.' }
  const bodyFile = join(home, 'article.md')
  const dataFile = join(home, 'article.json')
  await writeFile(bodyFile, '## A test section\n\nDisposable schema test.')
  await writeFile(dataFile, JSON.stringify(graph))
  stage = 'schema staged create and direct read-back'
  const draft = cli(['webflow', 'create-item', project, '--reference', reference, '--title', graph.headline, '--slug', reference,
    '--body-file', bodyFile, '--structured-data-file', dataFile])
  assert.equal(draft.adopted, false)
  const { collectionId, itemId } = draft
  const item = await provider.getItem(collectionId, itemId)
  assert.equal(item.fieldData.slug, reference)
  assert.equal(item.isDraft, true)
  assert.equal(item.lastUpdated, draft.lastUpdated)
  assert(!item.fieldData[field].includes('<'))
  assert.deepEqual(JSON.parse(item.fieldData[field]), graph)
  stage = 'schema one-item publication'
  const receipt = await provider.publishItem(collectionId, itemId)
  assert.deepEqual(receipt.publishedItemIds, [itemId])
  try {
    stage = 'schema public evidence and parity'
    stage = 'published JSON-LD field visibility'
    let live
    for (let i = 0; i < 5; i++) {
      live = await provider.getLiveItem(collectionId, itemId)
      if (typeof live.fieldData[field] === 'string') break
      await wait(1500)
    }
    if (typeof live.fieldData[field] !== 'string') {
      console.log('New field is present on staged item but absent from the live collection. Confirm the schema in Designer.')
      throw new Error('Live field missing')
    }
    assert.equal(live.fieldData[field], item.fieldData[field])
    assert.deepEqual(JSON.parse(live.fieldData[field]), graph)
    stage = 'schema public evidence and parity'
    let report
    for (let i = 0; i < 6; i++) {
      report = await api(project, 'items/' + itemId + '/schema-check?host=' + host)
      if (report.state === expected) break
      await wait(2000)
    }
    assert.equal(report.state, expected)
    assert.equal(report.templateEmbedMissing, expected === 'missing')
    assert.equal(report.transport.status, 200)
    assert.equal(report.stagedMatchesLive, true)
    if (expected === 'matched') assert(report.publicTypes.includes('BlogPosting'))
    const selected = row => [row.state, row.transport.contentHash, row.publicTypes, row.blocks, row.differences]
    assert.deepEqual(selected(cli(['webflow', 'schema-check', project, itemId, '--host', host])), selected(report))
    for (const client of [stdio, hosted]) {
      assert.deepEqual(selected(await tool(client, 'schema_check', { project, itemId, host })), selected(report))
    }
    console.log('PASS schema staged and live read-back, script-safe JSON, public evidence and all transports', expected)
  } finally {
    await provider.deleteLiveItem(collectionId, itemId)
    await assert.rejects(provider.getLiveItem(collectionId, itemId), error => error instanceof WebflowApiError && error.status === 404)
    assert.equal((await provider.getItem(collectionId, itemId)).fieldData.slug, reference)
    console.log('PASS unpublished only the disposable schema item and retained its staged version')
  }
}

// Synthetic stored rows exercise joins on a brand-new public URL without running Google or a crawl.
function seedControlledSources(url) {
  const observedAt = new Date(Date.now() - 1000).toISOString()
  const day = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString().slice(0, 10)
  const sourceUrl = new URL('/', url).href
  const db = createClient(database)
  try {
    db.transaction(tx => {
      for (const [id, kind] of [['fixture-gsc', 'gsc-sync'], ['fixture-crawl', 'site-audit']]) {
        tx.insert(runs).values({ id, projectId: 'simple', kind, status: 'completed', trigger: 'manual', createdAt: observedAt, finishedAt: observedAt }).run()
      }
      tx.insert(gscSearchData).values({
        id: 'fixture-query', projectId: 'simple', syncRunId: 'fixture-gsc', query: 'offline smoke fixture',
        date: day, page: url, clicks: 2, impressions: 12, position: '4', createdAt: observedAt,
      }).run()
      const scope = { projectId: 'simple', runId: 'fixture-crawl', attemptId: 'fixture-attempt', createdAt: observedAt, updatedAt: observedAt }
      tx.insert(siteCrawlAttempts).values({ id: scope.attemptId, projectId: scope.projectId, runId: scope.runId,
        attemptNumber: 1, createdAt: observedAt, updatedAt: observedAt }).run()
      tx.insert(siteCrawlSnapshots).values({ ...scope, id: 'fixture-graph', rootUrl: sourceUrl,
        complete: true, detailsAvailable: true, pagesDiscovered: 2, pagesFetched: 2, pagesErrored: 0 }).run()
      tx.insert(siteCrawlPages).values([
        { ...scope, id: 'fixture-root', nodeKey: 'root', url: sourceUrl, path: '/', parentPath: '/', fetchState: 'html' },
        { ...scope, id: 'fixture-post', nodeKey: 'post', url, path: new URL(url).pathname, parentPath: '/', fetchState: 'html', inboundOccurrences: 1 },
      ]).run()
      tx.insert(siteCrawlEdges).values({ ...scope, id: 'fixture-inbound', edgeKey: 'root-to-post',
        sourceNodeKey: 'root', sourceUrl, targetNodeKey: 'post', targetUrl: url, relation: 'anchor', occurrences: 1,
        anchors: ['canned test link'], placementContentOccurrences: 1,
      }).run()
    })
  } finally { db.$client.close() }
  return { observedAt, day }
}

async function runStagedPhase(stdio, hosted) {
  const provider = createWebflowClient({ siteId, token, fetchImpl: createGuardedFetch({ honorErrorRedirect: true }) })
  const site = await provider.getSite()
  const shortName = process.env.WEBFLOW_TEST_STAGING_SHORT_NAME
  assert(shortName && site.id === siteId && site.shortName === shortName, 'Verify the exact disposable staging site before applying a mapping')
  assert.equal(site.customDomains?.length ?? 0, 0, 'Selected staging site must not have custom domains')
  assert(process.env.WEBFLOW_TEST_COLLECTION, 'Name the disposable collection')
  if (phase === 'draft') assert.equal(process.env.WEBFLOW_TEST_ALLOW_DRAFT_WRITES, '1')
  if (phase === 'assets') assert.equal(process.env.WEBFLOW_TEST_ALLOW_ASSET_WRITES, siteId)
  if (phase === 'schema') {
    assert(['missing', 'matched'].includes(process.env.WEBFLOW_SCHEMA_SMOKE), 'Select the schema smoke fixture')
    assert.equal(process.env.WEBFLOW_TEST_ALLOW_SCHEMA_WRITES, siteId)
  }
  if (phase === 'release' || phase === 'controlled-diff') {
    assert.equal(process.env.WEBFLOW_TEST_RELEASE, '1')
    assert.equal(process.env.WEBFLOW_TEST_STAGING_HOST, shortName + '.webflow.io')
  }
  await onboard(stdio, hosted)
  await reserveReadBudget(phase === 'controlled-diff' || phase === 'release' ? 125 : 85)
  const draftStdio = await mcp('stdio')
  const draftHosted = await mcp('http')
  if (phase === 'draft') {
    stage = 'staged draft create, preview and revision guard'
    await smokeWebflowDrafts({ siteId, token, base, adminKey: keys.admin, home, cli, tool, stdio: draftStdio, hosted: draftHosted })
    return
  }
  if (phase === 'schema') return smokeSchema(draftStdio, draftHosted)
  if (phase === 'assets') {
    stage = 'isolated asset upload and optional placement'
    await smokeWebflowAssets({ siteId, token, home, cli, tool, stdio: draftStdio, hosted: draftHosted })
    return
  }

  stage = 'item-only staging release, public revision and unpublish'
  const status = await api('simple', 'status')
  assert(status.mappedCollection, 'Release requires the disposable mapped collection')
  const controlled = {}
  const observeRevision = phase === 'controlled-diff' ? async revision => {
    if (revision.name === 'before') controlled.sources = seedControlledSources(revision.url)
    else assert.equal(revision.url, controlled.before.url)
    controlled[revision.name] = { ...revision, snapshot: await syncSnapshot('simple', revision.host, draftHosted) }
  } : undefined
  await smokeWebflowRelease({ provider, siteId, project: 'simple', collection: { id: status.mappedCollection },
    home, cli, api, mcpTool: tool, stdio: draftStdio, hosted: draftHosted, observeRevision })
  if (observeRevision) {
    assert(controlled.before && controlled.after, 'Capture both disposable public revisions')
    await offlineReplay(draftStdio, draftHosted, null, null, controlled.after.host, controlled)
  }
}

// A phase drives several transports on the same site token. Leave room for
// read-back and cleanup before a burst. Never retry a write to pace the test.
async function reserveReadBudget(requests) {
  const guarded = createGuardedFetch({ honorErrorRedirect: true })
  let remaining
  const client = createWebflowClient({ siteId, token, fetchImpl: async (...args) => {
    const response = await guarded(...args)
    remaining = response.headers.get('x-ratelimit-remaining')
    return response
  } })
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await client.getSite()
      if (remaining == null || Number(remaining) >= requests || attempt) return
    } catch (error) {
      if (attempt || !(error instanceof WebflowApiError) || error.kind !== 'rate_limited') throw error
      assert((error.retryAfterMs ?? 0) <= 60000, 'Provider asked for a long pause')
    }
    console.log('Waiting for the next Webflow request window before', stage)
    await wait(61000)
  }
}

async function exercise() {
  await reserveReadBudget(phase === 'reads' ? 120 : 100)
  stage = 'unconnected status'
  assert.equal(cli(['webflow', 'status', 'simple']).status, 'not_connected')
  for (const [project, source] of [['simple', 'env'], ['advanced', 'stdin']]) {
    stage = 'connect ' + project + ' via ' + source
    const flags = source === 'env' ? ['--token-env', 'WEBFLOW_TEST_TOKEN'] : ['--token-stdin']
    const status = cli(['webflow', 'connect', project, '--site-id', siteId, ...flags], source)
    assert.equal(status.status, 'connected')
    assert((await readFile(config, 'utf8')).includes(token))
  }
  stage = 'restart and credential boundaries'
  await restart()
  await api('advanced', 'status', keys.scoped, 403)
  await api('simple', 'status', keys.read, 403)
  const stored = await mcp('stored')
  const listed = await stored.listTools()
  safe(listed)
  assert.deepEqual(listed.tools.map(t => t.name).filter(name => name.startsWith('canonry_webflow_')).sort(),
    ['canonry_webflow_changes', 'canonry_webflow_seo_context'])
  const stdio = await mcp('stdio')
  const hosted = await mcp('http')
  for (const project of ['simple', 'advanced']) {
    stage = project + ' live status parity'
    const status = await api(project, 'status')
    assert.equal(status.connected, true)
    assert.equal(status.mappedCollection, null)
    assert.deepEqual(stable(cli(['webflow', 'status', project])), stable(status))
    for (const client of [stdio, hosted]) {
      assert.deepEqual(stable(await tool(client, 'status', { project })), stable(status))
    }
    stage = project + ' doctor'
    const report = cli(['doctor', '--project', project, '--check', 'webflow.publish.connection'])
    assert.equal(report.checks.find(c => c.id === 'webflow.publish.connection')?.status, 'ok')
    console.log('PASS', project, 'CLI, API, stdio and hosted MCP status plus doctor')
  }
  if (phase === 'reads') await readInventory(stdio, hosted)
  else if (phase === 'metadata') await inspectPageMetadata(stdio, hosted)
  else await runStagedPhase(stdio, hosted)
  stage = 'project isolation after disconnect'
  await tool(await mcp('stdio'), 'disconnect', { project: 'simple' })
  await restart()
  assert.equal((await api('simple', 'status')).status, 'not_connected')
  assert.equal((await api('advanced', 'status')).connected, true)
  cli(['webflow', 'disconnect', 'advanced'])
  stage = 'last disconnect after restart'
  await restart()
  assert.equal((await api('advanced', 'status')).status, 'not_connected')
  assert(!(await readFile(config, 'utf8')).includes(token))
  await stop()
  for (const file of await readdir(home)) {
    if (file.startsWith('site.db')) assert(!(await readFile(join(home, file))).includes(token))
  }
  console.log('PASS denied reads, stored-only catalog, project isolation, restart and credential cleanup')
}

try {
  seedSentimentSmoke(database)
  // Replace the well-known synthetic keys before starting a server that can hold a real credential.
  const db = createClient(database)
  // The server seeds a live doctor probe every six hours and catches up missed
  // runs at restart. Exercise doctor explicitly so it cannot race offline replay.
  const now = new Date().toISOString()
  for (const projectId of ['simple', 'advanced']) {
    db.insert(schedules).values({
      id: 'smoke-doctor-' + projectId, projectId, kind: 'doctor', cronExpr: '0 */6 * * *',
      enabled: false, createdAt: now, updatedAt: now,
    }).run()
  }
  db.delete(apiKeys).run()
  for (const [id, key] of Object.entries(keys)) {
    db.insert(apiKeys).values({
      id, name: id, keyPrefix: key.slice(0, 9), keyHash: createHash('sha256').update(key).digest('hex'),
      scopes: id === 'admin' ? ['*'] : id === 'live' ? ['webflow.read-live'] : ['read'], projectId: id === 'scoped' ? 'simple' : null, createdAt: new Date().toISOString(),
    }).run()
  }
  const listener = createServer()
  listener.listen(0, '127.0.0.1')
  await once(listener, 'listening')
  const { port } = listener.address()
  await new Promise(resolve => listener.close(resolve))
  base = 'http://127.0.0.1:' + port + '/smoke'
  await writeFile(config, JSON.stringify({
    database, port, apiKey: keys.admin, apiUrl: base, host: '127.0.0.1', basePath: '/smoke/', telemetry: false, updateCheck: false, providers: {},
  }), { mode: 0o600 })
  await restart()
  await exercise()
} catch (error) {
  // Raw provider, assertion and child-process errors can contain secrets and private site content.
  console.error('Webflow smoke failed during', stage, error.code ?? error.name, error.stack?.split('\n').find(line =>
    /smoke-webflow(?:-release|-drafts|-assets)?\.mjs:\d+/u.test(line))?.trim())
  process.exitCode = 1
} finally {
  try { await stop() } finally { await rm(home, { recursive: true, force: true }) }
}
