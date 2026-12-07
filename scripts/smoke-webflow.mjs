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
import { apiKeys, createClient } from '../packages/db/src/index.js'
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
  const result = await client.callTool({ name: 'canonry_webflow_' + name, arguments: args })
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
  assert(!listed.tools.some(t => ['canonry_webflow_status', 'canonry_webflow_disconnect', 'canonry_webflow_connect'].includes(t.name)))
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
