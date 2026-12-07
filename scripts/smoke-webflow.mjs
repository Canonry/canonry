/**
 * Run with node --import tsx scripts/smoke-webflow.mjs after pnpm build:cli.
 * Supply WEBFLOW_TEST_SITE_ID and WEBFLOW_TEST_TOKEN for a dedicated test site.
 * Use a disposable collection with a reference field. Only opt in to field creation for a new test collection.
 */
import assert from 'node:assert/strict'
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
import { apiKeys, createClient } from '../packages/db/src/index.js'
import { smokeWebflowDrafts } from './smoke-webflow-drafts.mjs'
import { seedSentimentSmoke } from './sentiment-smoke-seed.js'

const { WEBFLOW_TEST_SITE_ID: siteId, WEBFLOW_TEST_TOKEN: token } = process.env
if (!siteId || !token) throw new Error('Supply WEBFLOW_TEST_SITE_ID and WEBFLOW_TEST_TOKEN for an isolated Webflow site.')
const root = fileURLToPath(new URL('../packages/canonry/', import.meta.url))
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
const keys = Object.fromEntries(['admin', 'read', 'scoped'].map(name => [name, 'cnry_' + randomBytes(24).toString('hex')]))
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
function cli(args, source) {
  const r = spawnSync(process.execPath, [join(root, 'bin/canonry.mjs'), ...args, '--format', 'json'], {
    cwd: home, encoding: 'utf8', timeout: 90000, maxBuffer: 8 * 1024 * 1024,
    env: source === 'env' ? { ...env, WEBFLOW_TEST_TOKEN: token } : env,
    input: source === 'stdin' ? token + '\r\n' : '',
  })
  safe(r.stdout + r.stderr)
  assert.equal(r.status, 0, 'CLI failed for ' + args.slice(0, 2).join(' '))
  return JSON.parse(r.stdout)
}
async function api(project, path, key = keys.admin, expected = 200) {
  const response = await fetch(base + '/api/v1/projects/' + project + '/webflow/' + path, {
    signal: AbortSignal.timeout(90000), headers: { authorization: 'Bearer ' + key },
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

async function exercise() {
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
  assert(!listed.tools.some(t => t.name.startsWith('canonry_webflow_')))
  const stdio = await mcp('stdio')
  const hosted = await mcp('http')
  for (const project of ['simple', 'advanced']) {
    stage = project + ' live status parity'
    const status = await api(project, 'status')
    assert.equal(status.connected, true)
    assert.deepEqual(stable(cli(['webflow', 'status', project])), stable(status))
    for (const client of [stdio, hosted]) {
      assert.deepEqual(stable(await tool(client, 'status', { project })), stable(status))
    }
    stage = project + ' doctor'
    const report = cli(['doctor', '--project', project, '--check', 'webflow.publish.connection'])
    assert.equal(report.checks.find(c => c.id === 'webflow.publish.connection')?.status, 'ok')
    console.log('PASS', project, 'CLI, API, stdio and hosted MCP status plus doctor')
  }
  await onboard(stdio, hosted)
  const draftStdio = await mcp('stdio')
  const draftHosted = await mcp('http')
  if (process.env.WEBFLOW_TEST_ALLOW_DRAFT_WRITES === '1') {
    stage = 'staged draft create, preview and revision guard'
    await smokeWebflowDrafts({ siteId, token, base, adminKey: keys.admin, home, cli, tool, stdio: draftStdio, hosted: draftHosted })
  }
  if (process.env.WEBFLOW_SCHEMA_SMOKE) await smokeSchema(draftStdio, draftHosted)
  else await readInventory(draftStdio, draftHosted)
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
  db.delete(apiKeys).run()
  for (const [id, key] of Object.entries(keys)) {
    db.insert(apiKeys).values({
      id, name: id, keyPrefix: key.slice(0, 9), keyHash: createHash('sha256').update(key).digest('hex'),
      scopes: id === 'admin' ? ['*'] : ['read'], projectId: id === 'scoped' ? 'simple' : null, createdAt: new Date().toISOString(),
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
  console.error('Webflow smoke failed during', stage, error.code ?? error.name, error.stack?.split('\n').find(line => line.includes('smoke-webflow.mjs:'))?.trim())
  process.exitCode = 1
} finally {
  try { await stop() } finally { await rm(home, { recursive: true, force: true }) }
}
