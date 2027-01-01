import Fastify from 'fastify'
import { eq, like } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { RunKinds, RunStatuses, RunTriggers } from '@canonry/canonry-contracts'
import { createTestDatabase } from '../../db/test/fixture.js'
import {
  apiKeys, auditLog, bingKeywordDemand, bingQueryStats, bingUrlInspections, gscDataWatermarks, gscDailyTotals, gscUrlInspections,
 projects, runs, sitemapListSyncs, storedSearchSites,
} from '@canonry/canonry-db'
import { apiRoutes, hashApiKey } from '../src/index.js'
import type { GoogleConnectionRecord } from '../src/google.js'
import type { BingConnectionRecord } from '../src/bing.js'

const date = '2026-04-01'
const now = date + 'T00:00:00Z'
const domain = 'example.com'
const oldSite = 'https://example.com/'
const newSite = 'https://example.com/new/'
const sitemap = 'https://example.com/custom-map.xml'

/** A server whose config names `site` for both connections, or holds neither. Connections can also be there without a site. */
function host(
  db: ReturnType<typeof createTestDatabase>, skipAuth = true, site: string | null = oldSite, bingToken?: () => Promise<string>, connected = site !== null,
) {
  const app = Fastify()
  let google: GoogleConnectionRecord | undefined = connected ? {
    domain, connectionType: 'gsc', propertyId: site, sitemapUrl: sitemap, accessToken: 'test', refreshToken: 'test',
    tokenExpiresAt: '2099-01-01T00:00:00Z', createdAt: now, updatedAt: now,
  } : undefined
  let bing: BingConnectionRecord | undefined = connected ? { domain, apiKey: 'test', siteUrl: site, createdAt: now, updatedAt: now } : undefined
  app.register(apiRoutes, {
    db, skipAuth, googleStateSecret: 'test-google-state-secret',
    getGoogleAuthConfig: () => ({ clientId: 'test', clientSecret: 'test' }),
    googleConnectionStore: {
      getConnection: host => host === domain ? google : undefined,
      listConnections: () => google ? [google] : [],
      upsertConnection: record => google = record,
      updateConnection: (_domain, _type, patch) => google && Object.assign(google, patch),
      deleteConnection: () => {
        google = undefined
        return true
      },
    },
    bingConnectionStore: {
      getConnection: host => host === domain ? bing : undefined,
      getCredential: bingToken && (() => ({ accountKey: 'account', accessToken: bingToken, ended: () => new Error('ended') })),
      upsertConnection: record => bing = record,
      updateConnection: (_domain, patch) => bing && Object.assign(bing, patch),
      deleteConnection: () => {
        bing = undefined
        return true
      },
    },
  })
  return Object.assign(app, { savedGoogle: () => google, savedBing: () => bing })
}

/** What an operator does with the `owner` project's connections, on engines that accept everything. */
function operator(app: ReturnType<typeof host>) {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async input => Response.json(String(input).includes('bing.com')
    ? { d: String(input).includes('GetUrlInfo') ? { HttpStatus: 200 } : [{ Url: oldSite, IsVerified: true }] }
    : { access_token: 'fresh', refresh_token: 'fresh', expires_in: 3600, inspectionResult: { indexStatusResult: { verdict: 'PASS' } } }))
  const ok = async (method: 'DELETE' | 'POST' | 'PUT', url: string, payload?: object) => {
    const response = await app.inject({ method, url: '/api/v1/projects/owner' + url, payload })
    expect(response.statusCode, response.body).toBeLessThan(300)
    return response
  }
  return {
    google: {
      disconnect: () => ok('DELETE', '/google/connections/gsc'),
      connect: async (propertyId: string) => {
        const start = (await ok('POST', '/google/connect', { type: 'gsc', propertyId })).json<{ authUrl: string; redirectUri: string }>()
        const callback = new URL(start.redirectUri)
        callback.search = new URLSearchParams({ state: new URL(start.authUrl).searchParams.get('state')!, code: 'test' }).toString()
        expect((await app.inject({ method: 'GET', url: callback.pathname + callback.search })).statusCode).toBe(200)
      },
      select: (propertyId: string) => ok('PUT', '/google/connections/gsc/property', { propertyId }),
      inspect: () => ok('POST', '/google/gsc/inspect', { url: oldSite }),
    },
    bing: {
      disconnect: () => ok('DELETE', '/bing/disconnect'),
      connect: async (siteUrl: string) => { await ok('POST', '/bing/connect', { apiKey: 'another' }); await ok('POST', '/bing/set-site', { siteUrl }) },
      select: (siteUrl: string) => ok('POST', '/bing/set-site', { siteUrl }),
      inspect: () => ok('POST', '/bing/inspect-url', { url: oldSite }),
    },
  }
}

function fixture(skipAuth = true, bingToken?: () => Promise<string>) {
  const db = createTestDatabase()
  const app = host(db, skipAuth, oldSite, bingToken)
  for (const id of ['owner', 'sibling', 'unrelated']) {
    db.insert(projects).values({ id, name: id, displayName: id, canonicalDomain: id === 'unrelated' ? 'elsewhere.test' : domain, country: 'US', language: 'en', createdAt: now, updatedAt: now }).run()
    db.insert(gscDailyTotals).values({ id, projectId: id, date, clicks: 7, impressions: 9, position: '2', createdAt: now }).run()
    db.insert(gscDataWatermarks).values({ projectId: id, dataThroughDate: date, updatedAt: now }).run()
    db.insert(bingQueryStats).values({ id, projectId: id, date, query: 'old site', clicks: 7, impressions: 9, syncedAt: now }).run()
    db.insert(bingKeywordDemand).values({ id, projectId: id, date, query: 'market demand', country: 'US', language: 'en', impressions: 11, broadImpressions: 15, syncedAt: now }).run()
    for (const engine of ['google', 'bing']) db.insert(sitemapListSyncs).values({ projectId: id, engine, syncedAt: now }).run()
  }
  return { app, db }
}

it('checks shared sitemap authority before discovery and again before saving its result', async () => {
  const { app, db } = fixture(false)
  onTestFinished(async () => {
    vi.restoreAllMocks()
    await app.close()
    db.$client.close()
  })
  const credentials = (id: string, projectId: string | null) => {
    const token = 'cnry_sitemap_' + id
    db.insert(apiKeys).values({
      id, name: id, projectId, scopes: ['*'], keyHash: hashApiKey(token), keyPrefix: token.slice(0, 8), createdAt: now,
    }).run()
    return { authorization: 'Bearer ' + token }
  }
  const limited = credentials('limited', 'owner')
  const admin = credentials('admin', null)
  const base = '/api/v1/projects/owner/google'
  const set = (headers: typeof admin) => app.inject({
    method: 'PUT', url: base + '/connections/gsc/sitemap', headers, payload: { sitemapUrl: 'https://example.com/new.xml' },
  })
  const discover = (headers: typeof admin) => app.inject({ method: 'POST', url: base + '/gsc/discover-sitemaps', headers })
  const saved = async () => (await app.inject({ method: 'GET', url: base + '/connections', headers: admin })).json()[0].sitemapUrl
  const found = 'https://example.com/discovered.xml'
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({ sitemap: [{ path: found }] }))
  for (const action of [set, discover]) {
    const refusal = await action(limited)
    expect(refusal.statusCode).toBe(403)
    expect(refusal.json().error.code).toBe('FORBIDDEN')
  }
  expect(fetch).not.toHaveBeenCalled()
  expect(await saved()).toBe(sitemap)
  expect((await set(admin)).statusCode).toBe(200)
  const moveSibling = (canonicalDomain: string) =>
    db.update(projects).set({ canonicalDomain }).where(eq(projects.id, 'sibling')).run()
  moveSibling('elsewhere.test')
  fetch.mockImplementationOnce(async () => {
    moveSibling(domain)
    return Response.json({ sitemap: [{ path: found }] })
  })
  const raced = await discover(limited)
  expect(fetch).toHaveBeenCalledTimes(1)
  expect(raced.statusCode).toBe(403)
  expect(raced.json().error.code).toBe('FORBIDDEN')
  expect(await saved()).toBe('https://example.com/new.xml')
  expect(db.select().from(runs).all()).toHaveLength(0)
  const accepted = await discover(admin)
  expect(accepted.statusCode).toBe(200)
  expect(await saved()).toBe(found)
  expect(db.select().from(runs).all()).toMatchObject([{ projectId: 'owner', kind: RunKinds['inspect-sitemap'] }])

  // Alone on the domain, a project key changes its own connection, never one that a deleted project left.
  moveSibling('elsewhere.test')
  for (const [madeBy, status] of [['deleted', 403], ['owner', 200]] as const) {
    app.savedGoogle()!.createdByProjectId = madeBy
    expect((await set(limited)).statusCode).toBe(status)
  }
})

describe('stored evidence after selecting a search property', () => {
  let context: ReturnType<typeof fixture>
  beforeEach(async () => {
    context = fixture()
    await context.app.ready()
  })
  afterEach(async () => {
    vi.restoreAllMocks()
    await context.app.close()
    context.db.$client.close()
  })

  it.each(['google', 'bing'] as const)('replacing the %s site waits for a shared sync and clears only evidence from the former site', async engine => {
    const { app, db } = context
    const isGoogle = engine === 'google'
    const select = (site: string) => isGoogle
      ? app.inject({ method: 'PUT', url: '/api/v1/projects/owner/google/connections/gsc/property', payload: { propertyId: site } })
      : app.inject({ method: 'POST', url: '/api/v1/projects/owner/bing/set-site', payload: { siteUrl: site } })
    const table = isGoogle ? gscDailyTotals : bingQueryStats
    const storedProjects = () => db.select({ id: table.projectId }).from(table).orderBy(table.projectId).all().map(row => row.id)
    db.insert(runs).values({ id: 'active', projectId: 'sibling', kind: isGoogle ? RunKinds['gsc-sync'] : RunKinds['bing-sync'], status: RunStatuses.running, trigger: RunTriggers.manual, createdAt: now }).run()
    expect((await select('https://EXAMPLE.com')).statusCode).toBe(200)
    expect((await select(newSite)).statusCode).toBe(409)
    expect(storedProjects()).toEqual(['owner', 'sibling', 'unrelated'])
    db.update(runs).set({ status: RunStatuses.completed }).where(eq(runs.id, 'active')).run()
    expect((await select(newSite)).statusCode).toBe(200)
    expect(storedProjects()).toEqual(['unrelated'])
    expect(db.select().from(sitemapListSyncs).where(eq(sitemapListSyncs.engine, engine)).all().map(row => row.projectId)).toEqual(['unrelated'])
    expect(db.select().from(sitemapListSyncs).where(eq(sitemapListSyncs.engine, isGoogle ? 'bing' : 'google')).all()).toHaveLength(3)
    expect(db.select().from(gscDataWatermarks).all()).toHaveLength(isGoogle ? 1 : 3)
    expect(db.select().from(bingKeywordDemand).all()).toHaveLength(3)
  })

  it('returns every stored row to its own site after a disconnect or a switch, and never mixes two sites', async () => {
    const { app, db } = context
    const sqlite = db.$client
    const act = operator(app)
    const engines = {
      google: ['gsc_search_data', 'gsc_daily_totals', 'gsc_report_breakdowns', 'gsc_query_daily_totals', 'gsc_url_inspections', 'gsc_coverage_snapshots', 'gsc_sitemaps', 'gsc_data_watermarks', 'gsc_surface_daily_totals', 'gsc_surface_coverage', 'gsc_ai_page_months', 'gsc_ai_page_reads'],
      bing: ['bing_url_inspections', 'bing_traffic_daily', 'bing_keyword_stats', 'bing_query_stats', 'bing_page_stats', 'bing_crawl_stats', 'bing_coverage_snapshots', 'bing_site_snapshots', 'bing_sitemaps', 'bing_link_syncs', 'bing_linked_pages', 'bing_inbound_links'],
    }
    // Fill every column by type, so a column or table that does not survive the trip shows up here.
    const fill = (table: string, count: number, label: string, project = 'owner') => {
      const columns = sqlite.prepare<[string], { name: string; type: string; optional: number }>(
        'SELECT name, type, NOT "notnull" AND NOT pk AS optional FROM pragma_table_info(?)',
      ).all(table)
      const insert = sqlite.prepare(`INSERT INTO ${table} VALUES (${columns.map(() => '?').join(',')})`)
      for (let i = 0; i < count; i++) insert.run(columns.map(({ name, type, optional }) =>
        name === 'row_id' ? null : name === 'project_id' ? project : name === 'sync_run_id' ? (i % 2 ? 'kept-run' : 'pruned-run')
          : optional && i % 3 === 0 ? null : type === 'INTEGER' ? i : type === 'REAL' ? i + 1 / 3 : `${label} "é" ${i}`))
    }
    for (const engine of ['google', 'bing'] as const) {
      const tables = engines[engine]
      const { disconnect, connect, select } = act[engine]
      const addRuns = () => ['kept-run', 'pruned-run'].forEach(id => db.insert(runs)
        .values({ id, projectId: 'owner', kind: RunKinds['gsc-sync'], status: RunStatuses.completed, trigger: RunTriggers.manual, createdAt: now }).onConflictDoNothing().run())
      addRuns()
      const stored = (project = 'owner') => Object.fromEntries(tables.map(table => [table, sqlite.prepare(`SELECT * FROM ${table} WHERE project_id = ? ORDER BY ${table === 'gsc_search_data' ? 'query' : '1, 2, 3'}`).all(project)
        // SQLite numbers Search Console rows again when they return.
        .map(row => ({ ...row as Record<string, unknown>, row_id: undefined }))]))
      const empty = Object.fromEntries(tables.map(table => [table, []]))
      // More than one archive chunk in the first table.
      for (const table of tables) if (table !== 'gsc_data_watermarks') fill(table, table === tables[0] ? 1_100 : table === 'bing_link_syncs' ? 1 : 4, 'old site')
      fill(tables[0]!, 2, 'sibling site', 'sibling')
      const [oldRows, sibling, unrelated] = [stored(), stored('sibling'), stored('unrelated')]
      const total = Object.values(oldRows).flat().length
      const lastMove = () => JSON.parse(sqlite.prepare("SELECT diff FROM audit_log WHERE project_id = 'owner' AND action LIKE '%.history-moved' ORDER BY rowid DESC").pluck().get() as string) as unknown

      await disconnect()
      expect([stored(), stored('sibling')], engine).toEqual([empty, empty])
      expect(lastMove(), engine).toEqual({ previousSite: oldSite, nextSite: null, archived: total, restored: 0 })
      // Rows collected meanwhile under another domain belong to no known site. They are kept apart, never returned to one.
      fill(tables[1]!, 2, 'stray')
      await connect(oldSite)
      expect(stored(), engine).toEqual(oldRows)
      expect(lastMove(), engine).toEqual({ previousSite: null, nextSite: oldSite, archived: 2, restored: total })

      await select(newSite)
      expect(stored(), engine).toEqual(empty)
      fill(tables[0]!, 3, 'new site')
      const newRows = stored()
      // An archived row that cannot return fails the whole change. It never goes missing.
      const taken = engine === 'google' ? 'gsc_daily_totals' : 'bing_query_stats'
      sqlite.prepare(`UPDATE ${taken} SET id = ? WHERE project_id = 'unrelated'`).run((oldRows[taken] as Array<{ id: string }>)[1]!.id)
      await expect(select(oldSite), engine).rejects.toThrow('expected 500')
      expect(stored(), engine).toEqual(newRows)
      sqlite.prepare(`UPDATE ${taken} SET id = 'unrelated' WHERE project_id = 'unrelated'`).run()
      await select(oldSite)
      expect([stored(), stored('sibling'), stored('unrelated')], engine).toEqual([oldRows, sibling, unrelated])
      expect(sqlite.prepare('SELECT DISTINCT property_id AS site FROM archived_connection_history WHERE connection = ? ORDER BY 1').all(engine === 'google' ? 'gsc' : 'bing')).toEqual([{ site: '' }, { site: newSite }])
      await disconnect()
      await connect('https://EXAMPLE.com/new/')
      expect(stored(), engine).toEqual(newRows)

      // A sync run removed while its site was away takes the rows that need it.
      sqlite.prepare("DELETE FROM runs WHERE id = 'pruned-run'").run()
      await select(oldSite)
      const orphaned = stored()
      for (const table of tables) {
        const required = sqlite.prepare("SELECT 1 FROM pragma_table_info(?) WHERE name = 'sync_run_id' AND \"notnull\"").get(table)
        const expected = (oldRows[table] as Array<Record<string, unknown>>).flatMap(row =>
          row.sync_run_id !== 'pruned-run' ? [row] : required ? [] : [{ ...row, sync_run_id: null }])
        expect(orphaned[table], `${engine} ${table}`).toEqual(expected)
      }

      // A project put on this domain outside the API still has an archive when it collects the site's days
      // again. No day may count twice, the older copy is kept, and tables it did not collect keep their archive.
      const move = (canonicalDomain: string) => db.update(projects).set({ canonicalDomain }).where(eq(projects.id, 'sibling')).run()
      const older = stored('sibling')[tables[0]!]!.length
      await disconnect()
      move('away.test')
      await connect(oldSite)
      move(domain)
      addRuns()
      fill(tables[0]!, 2, 'collected again', 'sibling')
      const again = stored('sibling')
      await disconnect()
      await connect(oldSite)
      expect(stored('sibling'), engine).toEqual({ ...sibling, [tables[0]!]: again[tables[0]!] })
      expect(sqlite.prepare("SELECT property_id AS site, table_name AS name, json_array_length(rows) AS rows FROM archived_connection_history WHERE project_id = 'sibling' AND connection = ?")
        .all(engine === 'google' ? 'gsc' : 'bing')).toEqual([{ site: '', name: tables[0], rows: older }])
      await disconnect()
    }
    expect(sqlite.pragma('foreign_key_check')).toEqual([])
  })

  it('takes a project\'s history off a site it leaves by changing domain, and returns it when the project comes back', async () => {
    const { app, db } = context
    const send = (method: 'PATCH' | 'POST', url: string, payload: object) => app.inject({ method, url: '/api/v1' + url, payload })
    const apply = (path: string, propertyUrl?: string) => (canonicalDomain: string) => send('POST', '/apply' + path, { apiVersion: 'canonry/v1', kind: 'Project',
      metadata: { name: 'sibling' }, spec: { displayName: 'sibling', canonicalDomain, country: 'US', language: 'en', ...(propertyUrl && { google: { gsc: { propertyUrl } } }) } })
    const stored = () => [gscDailyTotals, gscDataWatermarks, bingQueryStats].map(table => db.select({ id: table.projectId }).from(table).all().map(row => row.id).sort())
    const everyone = [['owner', 'sibling', 'unrelated'], ['owner', 'sibling', 'unrelated'], ['owner', 'sibling', 'unrelated']]
    const sync = db.insert(runs).values({ id: 'sync', projectId: 'sibling', kind: RunKinds['bing-sync'], status: RunStatuses.completed, trigger: RunTriggers.manual, createdAt: now }).returning().get()
    const set = (change: Partial<typeof sync>) => db.update(runs).set(change).where(eq(runs.id, 'sync')).run()
    for (const move of [apply(''), (canonicalDomain: string) => send('PATCH', '/projects/sibling', { canonicalDomain })]) {
      for (const kind of [RunKinds['gsc-sync'], RunKinds['bing-sync']]) {
        set({ kind, status: RunStatuses.running })
        const busy = await move('away.test')
        expect(busy.statusCode, busy.body).toBe(409)
        expect(busy.json().error.code).toBe('OPERATION_IN_PROGRESS')
        expect((await apply('/preview')('away.test')).json().error.code).toBe('OPERATION_IN_PROGRESS')
      }
      set({ status: RunStatuses.completed })
      // A preview moves nothing, not even in the transaction it rolls back.
      for (const table of ['gsc_daily_totals', 'bing_query_stats']) {
        db.$client.exec(`CREATE TEMP TRIGGER moved BEFORE DELETE ON ${table} BEGIN SELECT RAISE(ABORT, 'the history moved'); END`)
        expect((await apply('/preview')('away.test')).statusCode, table).toBe(200)
        expect((await move('away.test')).statusCode, table).toBe(500)
        db.$client.exec('DROP TRIGGER moved')
        expect(stored(), table).toEqual(everyone)
      }

      expect((await move('away.test')).statusCode).toBe(200)
      expect(stored()).toEqual(everyone.map(() => ['owner', 'unrelated']))
      expect((await move(domain)).statusCode).toBe(200)
      expect(stored()).toEqual(everyone)
    }

    // A project that comes from a domain with its own site does not wait for the sync of one already here, unless
    // it also changes the site here. The preview and the real change agree.
    expect((await apply('')('away.test')).statusCode).toBe(200)
    db.insert(storedSearchSites).values({ projectId: 'sibling', engine: 'google', site: 'https://away.test/' }).run()
    set({ projectId: 'owner', kind: RunKinds['gsc-sync'], status: RunStatuses.running })
    for (const path of ['/preview', '']) expect((await apply(path, newSite)(domain)).json().error?.code, path).toBe('OPERATION_IN_PROGRESS')
    for (const path of ['/preview', '']) expect((await apply(path, 'https://example.com')(domain)).statusCode, path).toBe(200)
    expect(stored()).toEqual(everyone)

    // No connection says which site this project's rows came from. They stay while it has no site to mix them with...
    const unrelated = async (canonicalDomain: string) => expect((await send('PATCH', '/projects/unrelated', { canonicalDomain })).statusCode).toBe(200)
    await unrelated('away.test')
    expect(stored()).toEqual(everyone)
    // ...and are then kept apart, whatever that site is later left for. A later batch joins them.
    for (const id of ['first', 'second']) {
      db.insert(gscDailyTotals).values({ id, projectId: 'unrelated', date: id, clicks: 1, impressions: 1, position: '1', createdAt: now }).run()
      await unrelated(domain)
      expect(stored()).toEqual(everyone.map(() => ['owner', 'sibling']))
      await unrelated('away.test')
      expect(stored()).toEqual(everyone.map(() => ['owner', 'sibling']))
    }
    expect(db.$client.prepare(`SELECT property_id AS site, group_concat(json_extract(row.value, '$[0]')) AS ids FROM archived_connection_history, json_each(rows) AS row
      WHERE project_id = 'unrelated' AND table_name = 'gsc_daily_totals' GROUP BY property_id`).all()).toEqual([{ site: '', ids: 'unrelated,first,second' }])
  })

  it('keeps every row with its own site when the config file changes outside the product', async () => {
    const { db } = context
    const byHand = 'HTTPS://Example.com'
    const restart = async (site: string | null) => {
      const next = host(db, true, site)
      onTestFinished(() => next.close())
      await next.ready()
      return operator(next)
    }
    for (const engine of ['google', 'bing'] as const) {
      const stored = () => (engine === 'google' ? [gscDailyTotals, gscUrlInspections] : [bingQueryStats, bingUrlInspections])
        .map(table => db.select().from(table).where(eq(table.projectId, 'owner')).all())
      // The rows an earlier version stored are taken for the selected site's, and stay where they are.
      const moves = db.select().from(auditLog).where(like(auditLog.action, '%.history-moved')).all()
      await (await restart(byHand))[engine].inspect()
      expect(db.select().from(auditLog).where(like(auditLog.action, '%.history-moved')).all(), engine).toEqual(moves)
      const old = stored()
      expect(old.map(rows => rows.length), engine).toEqual([1, 1])
      expect(db.select().from(sitemapListSyncs).where(eq(sitemapListSyncs.engine, engine)).all(), engine).toHaveLength(3)

      // The file loses the connection. The same site selected again still has its rows.
      const lost = (await restart(null))[engine]
      await lost.connect(oldSite)
      expect(stored(), engine).toEqual(old)

      // An older copy of the file names the site the project left. A start moves nothing, and the next stored row does.
      await lost.select(newSite)
      await lost.inspect()
      const replaced = stored()
      expect(replaced.map(rows => rows.length), engine).toEqual([0, 1])
      const older = (await restart(byHand))[engine]
      expect(stored(), engine).toEqual(replaced)
      // A move that fails half way leaves everything as it was.
      db.$client.exec("CREATE TEMP TRIGGER full BEFORE INSERT ON stored_search_sites BEGIN SELECT RAISE(ABORT, 'database or disk is full'); END")
      await expect(older.inspect(), engine).rejects.toThrow(/expected 50[02]/)
      db.$client.exec('DROP TRIGGER full')
      expect(stored(), engine).toEqual(replaced)
      await older.inspect()
      expect(stored(), engine).toEqual([old[0], [...old[1]!, expect.objectContaining({ url: oldSite })]])
      const back = stored()
      await older.select(newSite)
      expect(stored(), engine).toEqual(replaced)

      // The same copy put back after a disconnect. A table that holds rows again keeps only those, so no day counts twice.
      await older.disconnect()
      expect(stored(), engine).toEqual([[], []])
      const again = { id: 'again', projectId: 'owner', date: '2026-04-02', clicks: 1, impressions: 1 }
      if (engine === 'google') db.insert(gscDailyTotals).values({ ...again, position: '1', createdAt: now }).run()
      else db.insert(bingQueryStats).values({ ...again, query: 'again', syncedAt: now }).run()
      await (await restart(byHand))[engine].inspect()
      expect(stored(), engine).toEqual([[expect.objectContaining(again)], [...back[1]!, expect.objectContaining({ url: oldSite })]])
    }
  })

  it('moves the rows of a site the config file no longer names as soon as the project acts on its connection', async () => {
    const { db } = context
    const restart = async (site: string | null, connected?: boolean) => {
      const next = host(db, true, site, undefined, connected)
      onTestFinished(() => next.close())
      await next.ready()
      return {
        ...operator(next), savedBing: next.savedBing,
        moveTo: (canonicalDomain: string) => next.inject({ method: 'PATCH', url: '/api/v1/projects/owner', payload: { canonicalDomain } }),
      }
    }
    for (const engine of ['google', 'bing'] as const) {
      const table = engine === 'google' ? gscDailyTotals : bingQueryStats
      const live = () => db.select().from(table).where(eq(table.projectId, 'owner')).all()
      const archivedFor = () => db.$client.prepare("SELECT DISTINCT property_id FROM archived_connection_history WHERE project_id = 'owner' AND connection = ?").pluck().all(engine === 'google' ? 'gsc' : 'bing')
      await (await restart(oldSite))[engine].inspect()
      const old = live()
      expect(old, engine).toHaveLength(1)

      // The file names another site. Selecting that one again does not wait for the next sync. Where rows move it waits
      // for a running one, but not for that of a project whose rows already come from this site.
      const { savedBing, [engine]: edited } = await restart(newSite)
      const run = db.insert(runs).values({ id: engine, projectId: 'owner', kind: engine === 'google' ? RunKinds['gsc-sync'] : RunKinds['bing-sync'], status: RunStatuses.running, trigger: RunTriggers.manual, createdAt: now }).returning().get()
      const set = (change: Partial<typeof run>) => db.update(runs).set(change).where(eq(runs.id, engine)).run()
      const cameFrom = (projectId: string, site: string) => db.insert(storedSearchSites).values({ projectId, engine, site })
        .onConflictDoUpdate({ target: [storedSearchSites.projectId, storedSearchSites.engine], set: { site } }).run()
      for (const [moves, stays] of [['sibling', 'owner'], ['owner', 'sibling']] as const) {
        cameFrom(moves, oldSite)
        cameFrom(stays, newSite)
        set({ projectId: moves })
        await expect(edited.select(newSite), `${engine} ${moves}`).rejects.toThrow('expected 409')
        expect(live(), `${engine} ${moves}`).toEqual(old)
        set({ projectId: stays })
        await edited.select(newSite)
      }
      set({ status: RunStatuses.completed })
      expect([live(), archivedFor()], engine).toEqual([[], [oldSite]])
      // A Bing refresh that waits for its turn is dropped when this date changes.
      expect(savedBing()).toMatchObject({ siteUrl: newSite, updatedAt: now })
      await edited.select(oldSite)
      expect([live(), archivedFor()], engine).toEqual([old, []])

      // The file keeps the connection without its site, or loses it before the project changes domain.
      await (await restart(null, true))[engine].disconnect()
      expect([live(), archivedFor()], engine).toEqual([[], [oldSite]])
      // An older copy of the file is put back, and the site it names selected again.
      await (await restart(oldSite))[engine].select(oldSite)
      expect([live(), archivedFor()], engine).toEqual([old, []])
      const lost = await restart(null)
      set({ projectId: 'owner', status: RunStatuses.running })
      expect((await lost.moveTo('away.test')).json().error?.code, engine).toBe('OPERATION_IN_PROGRESS')
      set({ status: RunStatuses.completed })
      expect((await lost.moveTo('away.test')).statusCode).toBe(200)
      expect([live(), archivedFor()], engine).toEqual([[], [oldSite]])
      expect((await lost.moveTo(domain)).statusCode).toBe(200)
      await lost[engine].connect(oldSite)
      expect([live(), archivedFor()], engine).toEqual([old, []])
    }
  })

  it('keeps a platform profile out of the shared website selection and consent flow', async () => {
    const { app, db } = context
    const base = '/api/v1/projects/owner/google'
    const profile = 'sc-creator-profile:youtube.com/channel/UC38IQsAvIsxxjztdMZQtwHA'
    const select = (propertyId: string) => app.inject({ method: 'PUT', url: base + '/connections/gsc/property', payload: { propertyId } })
    const connect = (propertyId: string) => app.inject({ method: 'POST', url: base + '/connect', payload: { type: 'gsc', propertyId } })
    for (const action of [select, connect]) {
      const blocked = await action(profile)
      expect(blocked.statusCode).toBe(400)
      expect(blocked.json().error.code).toBe('VALIDATION_ERROR')
      expect((await action(oldSite)).statusCode).toBe(200)
    }
    expect(db.select().from(gscDailyTotals).all()).toHaveLength(3)
    expect((await app.inject({ method: 'GET', url: base + '/connections' })).json()).toMatchObject([{ propertyId: oldSite, sitemapUrl: sitemap }])
  })

  it('discards a single URL inspection returned after the project\'s Google property or domain changed', async () => {
    const { app, db } = context
    for (const [method, url, payload] of [
      ['PUT', '/api/v1/projects/owner/google/connections/gsc/property', { propertyId: newSite }],
      ['PATCH', '/api/v1/projects/owner', { canonicalDomain: 'away.test' }],
    ] as const) {
      const started = Promise.withResolvers<void>()
      const result = Promise.withResolvers<Response>()
      vi.spyOn(globalThis, 'fetch').mockImplementation(() => {
        started.resolve()
        return result.promise
      })
      const inspection = app.inject({ method: 'POST', url: '/api/v1/projects/owner/google/gsc/inspect', payload: { url: oldSite } }).then(response => response)
      await started.promise
      expect((await app.inject({ method, url, payload })).statusCode).toBe(200)
      result.resolve(Response.json({ inspectionResult: { indexStatusResult: { verdict: 'PASS' } } }))
      const late = await inspection
      expect(late.statusCode, late.body).toBe(409)
      expect(late.json().error.code).toBe('OPERATION_IN_PROGRESS')
      expect(db.select().from(gscUrlInspections).all()).toEqual([])
    }
  })

  it.each(['read the URL', 'renewed the sign-in'])('stores no Bing URL check that was cancelled before Bing %s', async waitsFor => {
    let meanwhile = async () => {}
    const renews = waitsFor === 'renewed the sign-in'
    const { app, db } = renews ? fixture(true, async () => { await meanwhile(); return 'renewed' }) : context
    if (renews) onTestFinished(async () => { await app.close(); db.$client.close() })
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      if (!renews) await meanwhile()
      return Response.json({ d: { HttpStatus: 200 } })
    })
    for (const cancelled of [true, false]) {
      meanwhile = async () => {
        const { id } = db.select().from(runs).where(eq(runs.status, RunStatuses.running)).get()!
        if (cancelled) expect((await app.inject({ method: 'POST', url: `/api/v1/runs/${id}/cancel` })).statusCode).toBe(200)
        const change = await app.inject({ method: 'POST', url: '/api/v1/projects/owner/bing/set-site', payload: { siteUrl: newSite } })
        expect(change.statusCode, change.body).toBe(cancelled ? 200 : 409)
      }
      const late = await app.inject({ method: 'POST', url: '/api/v1/projects/owner/bing/inspect-url', payload: { url: oldSite } })
      expect(late.statusCode, late.body).toBe(cancelled ? 409 : 200)
      if (cancelled) expect(late.json().error.code).toBe('RUN_CANCELLED')
      expect(db.select().from(bingUrlInspections).all()).toHaveLength(cancelled ? 0 : 1)
      expect(db.select({ status: runs.status }).from(runs).all()).toEqual([{ status: cancelled ? RunStatuses.cancelled : RunStatuses.completed }])
      if (cancelled) {
        db.delete(runs).run()
        expect((await app.inject({ method: 'POST', url: '/api/v1/projects/owner/bing/set-site', payload: { siteUrl: oldSite } })).statusCode).toBe(200)
      }
    }
  })

  it('never queues a sitemap discovered for a previous property', async () => {
    const { app, db } = context
    const base = '/api/v1/projects/owner/google'
    vi.spyOn(globalThis, 'fetch').mockImplementationOnce(async () => {
      const change = await app.inject({ method: 'PUT', url: base + '/connections/gsc/property', payload: { propertyId: newSite } })
      expect(change.statusCode).toBe(200)
      return Response.json({ sitemap: [{ path: sitemap }] })
    })
    const response = await app.inject({ method: 'POST', url: base + '/gsc/discover-sitemaps' })
    expect(response.statusCode).toBe(409)
    expect(response.json().error.code).toBe('OPERATION_IN_PROGRESS')
    expect(db.select().from(runs).all()).toHaveLength(0)
    expect((await app.inject({ method: 'GET', url: base + '/connections' })).json()).toMatchObject([{ propertyId: newSite, sitemapUrl: null }])
  })

  it('keeps an authorized sitemap across Google consent and drops it when the selected property excludes it', async () => {
    const { app } = context
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ access_token: 'fresh', refresh_token: 'fresh', expires_in: 3600 }))
    const projectUrl = '/api/v1/projects/owner/google'
    const start = await app.inject({ method: 'POST', url: projectUrl + '/connect', payload: { type: 'gsc' } })
    const authorization = start.json<{ authUrl: string; redirectUri: string }>()
    const state = new URL(authorization.authUrl).searchParams.get('state')!
    const callback = new URL(authorization.redirectUri)
    callback.search = new URLSearchParams({ state, code: 'test' }).toString()
    expect((await app.inject({ method: 'GET', url: callback.pathname + callback.search })).statusCode).toBe(200)
    expect((await app.inject({ method: 'GET', url: projectUrl + '/connections' })).json()).toMatchObject([{ propertyId: oldSite, sitemapUrl: sitemap }])
    const select = (propertyId: string) => app.inject({ method: 'PUT', url: projectUrl + '/connections/gsc/property', payload: { propertyId } })
    expect((await select('sc-domain:example.com')).json()).toMatchObject({ sitemapUrl: sitemap })
    expect((await select(newSite)).json()).toMatchObject({ sitemapUrl: null })
  })
})
