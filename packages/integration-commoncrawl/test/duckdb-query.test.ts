import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { gzipSync } from 'node:zlib'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { queryBacklinks, queryDomainRanks } from '../src/duckdb-query.js'

let duckdb: unknown
let tmpDir: string
let vertexPath: string
let edgesPath: string

const vertices: { id: number; revDomain: string; numHosts: number }[] = [
  { id: 1, revDomain: 'io.roots', numHosts: 5 },
  { id: 2, revDomain: 'com.laravel', numHosts: 10 },
  { id: 3, revDomain: 'com.github', numHosts: 20000 },
  { id: 4, revDomain: 'com.reddit', numHosts: 8000 },
  { id: 5, revDomain: 'org.wordpress', numHosts: 12000 },
  { id: 6, revDomain: 'com.stackoverflow', numHosts: 15000 },
  { id: 7, revDomain: 'com.medium', numHosts: 7000 },
  { id: 8, revDomain: 'example.unused', numHosts: 1 },
]

const edges: { fromId: number; toId: number }[] = [
  { fromId: 3, toId: 1 },
  { fromId: 4, toId: 1 },
  { fromId: 5, toId: 1 },
  { fromId: 6, toId: 2 },
  { fromId: 7, toId: 2 },
  { fromId: 3, toId: 2 },
  { fromId: 8, toId: 8 },
]

function verticesTsv(): string {
  return vertices
    .map((v) => `${v.id}\t${v.revDomain}\t${v.numHosts}`)
    .join('\n') + '\n'
}

function edgesTsv(): string {
  return edges.map((e) => `${e.fromId}\t${e.toId}`).join('\n') + '\n'
}

beforeAll(async () => {
  duckdb = await import('@duckdb/node-api')
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cc-duckdb-'))
  vertexPath = path.join(tmpDir, 'vertices.txt.gz')
  edgesPath = path.join(tmpDir, 'edges.txt.gz')
  await fs.writeFile(vertexPath, gzipSync(Buffer.from(verticesTsv(), 'utf8')))
  await fs.writeFile(edgesPath, gzipSync(Buffer.from(edgesTsv(), 'utf8')))
})

afterAll(async () => {
  await fs.rm(tmpDir, { recursive: true, force: true })
})

describe('queryBacklinks', () => {
  test('returns forward-domain rows for a single target, sorted by num_hosts DESC', async () => {
    const rows = await queryBacklinks({
      vertexPath,
      edgesPath,
      targets: ['roots.io'],
      duckdb,
    })
    expect(rows).toEqual([
      { targetDomain: 'roots.io', linkingDomain: 'github.com', numHosts: 20000 },
      { targetDomain: 'roots.io', linkingDomain: 'wordpress.org', numHosts: 12000 },
      { targetDomain: 'roots.io', linkingDomain: 'reddit.com', numHosts: 8000 },
    ])
  })

  test('covers multiple targets in a single pass', async () => {
    const rows = await queryBacklinks({
      vertexPath,
      edgesPath,
      targets: ['roots.io', 'laravel.com'],
      duckdb,
    })
    expect(rows).toEqual([
      { targetDomain: 'laravel.com', linkingDomain: 'github.com', numHosts: 20000 },
      { targetDomain: 'laravel.com', linkingDomain: 'stackoverflow.com', numHosts: 15000 },
      { targetDomain: 'laravel.com', linkingDomain: 'medium.com', numHosts: 7000 },
      { targetDomain: 'roots.io', linkingDomain: 'github.com', numHosts: 20000 },
      { targetDomain: 'roots.io', linkingDomain: 'wordpress.org', numHosts: 12000 },
      { targetDomain: 'roots.io', linkingDomain: 'reddit.com', numHosts: 8000 },
    ])
  })

  test('applies limitPerTarget using a window function', async () => {
    const rows = await queryBacklinks({
      vertexPath,
      edgesPath,
      targets: ['roots.io', 'laravel.com'],
      limitPerTarget: 1,
      duckdb,
    })
    expect(rows).toEqual([
      { targetDomain: 'laravel.com', linkingDomain: 'github.com', numHosts: 20000 },
      { targetDomain: 'roots.io', linkingDomain: 'github.com', numHosts: 20000 },
    ])
  })

  test('returns empty array for unknown targets', async () => {
    const rows = await queryBacklinks({
      vertexPath,
      edgesPath,
      targets: ['nope.example'],
      duckdb,
    })
    expect(rows).toEqual([])
  })

  test('short-circuits on empty target list without touching duckdb', async () => {
    const rows = await queryBacklinks({
      vertexPath,
      edgesPath,
      targets: [],
      duckdb: null,
    })
    expect(rows).toEqual([])
  })
})

describe('queryDomainRanks', () => {
  test('finds each target by column name in both published layouts, and counts every ranked site', async () => {
    const targets = ['roots.io', 'shop.example', 'nope.example']
    const layouts = [
      ['#harmonicc_pos\t#harmonicc_val\t#pr_pos\t#pr_val\t#host_rev', '1\t3.1E7\t2\t0.02\tcom.github', '2\t2.9E7\t9\t0.001\tio.roots', '3\t1.4E7\t4\t0.003\torg.wordpress', '4\t12.5\t3\t1.0E-9\texample.shop'],
      ['#harmonicc_pos\t#harmonicc_val\t#pr_pos\t#pr_val\t#host_rev\t#n_hosts', '1\t3.1E7\t2\t0.02\tcom.github\t90', '2\t2.9E7\t9\t0.001\tio.roots\t5', '3\t1.4E7\t4\t0.003\torg.wordpress\t7', '4\t12.5\t3\t1.0E-9\texample.shop\t1'],
    ]
    for (const [index, lines] of layouts.entries()) {
      const ranksPath = path.join(tmpDir, `ranks-${index}.txt.gz`)
      await fs.writeFile(ranksPath, gzipSync(Buffer.from(`${lines.join('\n')}\n`, 'utf8')))
      const { sitesInRelease, rows } = await queryDomainRanks({ ranksPath, targets, duckdb })
      expect(sitesInRelease).toBe(4)
      expect(rows.sort((a, b) => a.rank - b.rank)).toEqual([
        { domain: 'roots.io', rank: 2, harmonicCentrality: 2.9e7 },
        { domain: 'shop.example', rank: 4, harmonicCentrality: 12.5 },
      ])
    }
  })
})
