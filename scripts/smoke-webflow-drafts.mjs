import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { readFile, stat } from 'node:fs/promises'
import { createGuardedFetch } from '../packages/api-routes/src/guarded-fetch.js'
import { createWebflowClient } from '../packages/integration-webflow/src/index.js'

// Called only by the isolated harness after explicit permission to write staged items.
export async function smokeWebflowDrafts({ siteId, token, base, adminKey, home, cli, tool, stdio, hosted }) {
  assert.equal(process.env.WEBFLOW_TEST_ALLOW_DRAFT_WRITES, '1')
  assert(process.env.WEBFLOW_TEST_COLLECTION, 'Name the disposable collection explicitly before enabling draft writes')
  const shortName = process.env.WEBFLOW_TEST_STAGING_SHORT_NAME
  assert(shortName, 'Set WEBFLOW_TEST_STAGING_SHORT_NAME for the dedicated disposable site')
  const source = createWebflowClient({ siteId, token, fetchImpl: createGuardedFetch({ honorErrorRedirect: true }) })
  const site = await source.getSite()
  assert.equal(site.id, siteId)
  assert.equal(site.shortName, shortName)
  assert.deepEqual(site.customDomains ?? [], [], 'Draft smoke requires a disposable staging-only site')
  const project = 'simple'
  const reference = 'canonry-smoke-' + randomBytes(7).toString('hex')
  const title = 'Canonry disposable draft ' + reference
  const body = { format: 'markdown', content: '## Smoke check\n\nA [test link](https://example.com/path) with **emphasis**.' }
  const results = await Promise.all([stdio, hosted].map(mcp =>
    tool(mcp, 'create_item', { project, reference, title, slug: reference, body })))
  assert.deepEqual(results.map(row => row.adopted).sort(), [false, true])
  const [created] = results
  assert.equal(created.itemId, results[1].itemId)
  assert.deepEqual(created.mismatched, [])
  const { collectionId, itemId } = created
  const mapping = cli(['webflow', 'onboard', project, '--collection', process.env.WEBFLOW_TEST_COLLECTION])
  const referenceField = mapping.mappings.find(row => row.field === 'reference').target.slug
  const bodyField = mapping.mappings.find(row => row.field === 'body').target.slug
  const list = await source.listItems(collectionId)
  assert.equal(list.truncated, false)
  assert.equal(list.rows.filter(row => row.fieldData[referenceField] === reference).length, 1)
  assert.equal((await source.getItem(collectionId, itemId)).isDraft, true)
  const save = join(home, reference + '.html')
  const preview = cli(['webflow', 'preview', project, itemId, '--out', save])
  assert.equal((await stat(save)).mode & 0o077, 0)
  assert.equal(await readFile(save, 'utf8'), preview.html)
  assert.deepEqual(await tool(hosted, 'preview', { project, itemId }), preview)
  assert.deepEqual(preview.headings, [{ level: 2, text: 'Smoke check' }])
  assert.equal(preview.comparison, 'no_live_item')
  assert(!preview.html.includes('href='))
  // An independent staged write models a Designer edit after review.
  await source.updateDraftItem(collectionId, itemId, { fieldData: { name: 'Changed outside Canonry' } })
  const fresh = await source.getItem(collectionId, itemId)
  assert.notEqual(fresh.lastUpdated, preview.lastUpdated)
  const stale = await fetch(base + '/api/v1/projects/' + project + '/webflow/items/' + itemId, {
    method: 'PATCH', headers: { authorization: 'Bearer ' + adminKey, 'content-type': 'application/json' },
    body: JSON.stringify({ expectedUpdated: preview.lastUpdated, title: 'Would overwrite the other edit' }),
    signal: AbortSignal.timeout(90_000),
  })
  assert.equal(stale.status, 409)
  assert.equal((await source.getItem(collectionId, itemId)).fieldData.name, 'Changed outside Canonry')
  const updated = cli(['webflow', 'update-item', project, itemId, '--expected-updated', fresh.lastUpdated, '--title', title])
  assert.equal(updated.live, false)
  assert.deepEqual(updated.applied, ['title'])
  assert.equal((await source.getItem(collectionId, itemId)).fieldData[bodyField], fresh.fieldData[bodyField])

  const existing = process.env.WEBFLOW_TEST_PUBLISHED_ITEM_ID
  if (existing) {
    const liveBefore = await source.getLiveItem(collectionId, existing)
    const stagedBefore = await source.getItem(collectionId, existing)
    const smokeTitle = 'Staged check ' + reference
    let edit
    try {
      edit = cli(['webflow', 'update-item', project, existing, '--expected-updated', stagedBefore.lastUpdated, '--title', smokeTitle])
      assert.equal(edit.live, false)
      assert.deepEqual(await source.getLiveItem(collectionId, existing), liveBefore)
      console.log('PASS staged edit left the existing disposable live item unchanged.')
    } finally {
      if (edit) {
        const stagedNow = await source.getItem(collectionId, existing)
        assert.equal(stagedNow.lastUpdated, edit.lastUpdated, 'The staged item changed independently; the smoke will not overwrite it')
        assert.equal(stagedNow.fieldData.name, smokeTitle)
        const restored = cli(['webflow', 'update-item', project, existing, '--expected-updated', stagedNow.lastUpdated, '--title', stagedBefore.fieldData.name])
        assert.equal(restored.live, false)
        assert.deepEqual(await source.getLiveItem(collectionId, existing), liveBefore)
      }
    }
  }
  console.log('PASS concurrent draft adoption, direct collection proof, private preview, stale edit refusal and verified update.')
}
