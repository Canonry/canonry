import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { isDeepStrictEqual } from 'node:util'
import { readWebflowPublicHtml } from '../packages/api-routes/src/webflow-seo-html.js'

const stagingHost = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.webflow\.io$/

async function verifiedSite(provider, siteId, collection) {
  const { WEBFLOW_TEST_STAGING_HOST: host, WEBFLOW_TEST_DESIGNER_PAGE_ID: pageId,
    WEBFLOW_TEST_DESIGNER_PENDING_TITLE: pending, WEBFLOW_TEST_DESIGNER_PUBLIC_TITLE: served,
    WEBFLOW_TEST_TEMP_TITLE: temporary } = process.env
  assert(host && stagingHost.test(host), 'Select the dedicated Webflow staging hostname with WEBFLOW_TEST_STAGING_HOST')
  assert(pageId && /^[a-f\d]{24}$/iu.test(pageId), 'Supply the exact dedicated Designer page ID')
  assert(temporary === '1' || pending && served && pending !== served,
    'Supply distinct staged/public titles for a pending disposable Designer page edit')
  const site = await provider.getSite()
  assert.equal(site.id.toLowerCase(), siteId.toLowerCase())
  assert.equal(host, site.shortName + '.webflow.io')
  assert(Array.isArray(site.customDomains) && site.customDomains.length === 0, 'Verify the disposable site has zero custom domains')
  const collections = await provider.listCollections()
  assert(collections.rows.some(row => row.id === collection.id), 'Verify the mapped collection on the dedicated test site')
  const pages = await provider.listPages()
  const page = pages.rows.find(row => row.id === pageId)
  assert(page && !page.collectionId && !page.isBranch && page.publishedPath?.startsWith('/'), 'Select a previously published static Designer page')
  assert(!page.publishedPath.startsWith('//'), 'Unsafe Designer page path')
  if (temporary === '1') assert.equal(page.publishedPath, '/instructions', 'Temporary edit requires the dedicated Instructions page')
  const url = new URL(page.publishedPath, 'https://' + host)
  assert.equal(url.hostname, host)
  return { host, pageId, pending, served, temporary: temporary === '1', url: url.href }
}

async function publicTitle(selection) {
  const html = await readWebflowPublicHtml({ url: selection.url, allowedHosts: [selection.host] })
  assert.equal(html.transport.status, 200)
  return html.metadata.find(row => row.kind === 'title')?.value ?? null
}

async function designerState(provider, selection) {
  const page = await provider.getPage(selection.pageId)
  assert.equal(page.seo?.title, selection.pending, 'Expected pending staged SEO title')
  assert.equal(await publicTitle(selection), selection.served, 'Pending SEO title reached the public page')
  return { stagedRevision: page.lastUpdated, publicTitle: selection.served }
}

async function withDesignerEdit(provider, selection, smoke) {
  if (!selection.temporary) return smoke(selection)
  const original = await provider.getPage(selection.pageId)
  assert.equal(original.publishedPath, '/instructions')
  const served = await publicTitle(selection)
  assert(typeof original.seo?.title === 'string' && original.seo.title === served,
    'The temporary edit requires a saved staged SEO title that matches the current public title')
  const pending = 'Canonry pending SEO smoke ' + randomBytes(10).toString('hex')
  const originalSeo = {
    title: original.seo.title,
    ...(typeof original.seo.description === 'string' ? { description: original.seo.description } : {}),
  }
  const originalOg = Object.fromEntries(Object.entries(original.openGraph ?? {}).filter(([field, value]) =>
    ['title', 'description', 'titleCopied', 'descriptionCopied'].includes(field) && value != null))
  try {
    await provider.updatePageSettings(selection.pageId, { seo: { ...originalSeo, title: pending } })
    return await smoke({ ...selection, pending, served })
  } finally {
    const current = await provider.getPage(selection.pageId)
    if (current.seo?.title === pending) {
      await provider.updatePageSettings(selection.pageId, {
        seo: originalSeo, ...(Object.keys(originalOg).length ? { openGraph: originalOg } : {}),
      })
    }
    const restored = await provider.getPage(selection.pageId)
    assert.deepEqual(restored.seo, original.seo, 'Restore the original staged SEO metadata')
    assert.deepEqual(restored.openGraph, original.openGraph, 'Restore the original staged Open Graph metadata')
    assert.equal(await publicTitle(selection), served, 'Public Instructions title stays unchanged')
    console.log('PASS original staging SEO and Open Graph metadata restored and verified')
  }
}

function printRelease(label, receipt) {
  const publishedAt = Date.parse(receipt.current?.lastPublished ?? '')
  const requestedAt = Date.parse(receipt.requestedAt ?? '')
  const previousAt = Date.parse(receipt.previous?.lastPublished ?? '')
  const observed = receipt.public
  console.log('Webflow release receipt', label, JSON.stringify({
    submission: receipt.submission, published: receipt.published, served: receipt.served,
    current: Boolean(receipt.current), url: Boolean(receipt.url),
    publishedAfterRequestMs: Number.isFinite(publishedAt - requestedAt) ? publishedAt - requestedAt : null,
    publishedAfterPreviousMs: Number.isFinite(publishedAt - previousAt) ? publishedAt - previousAt : null,
    publicStatus: observed?.status ?? null, publicAttempts: observed?.attempts ?? 0,
    publicTitleMatch: observed?.titleMatches ?? null, publicBodyMatch: observed?.bodyMatches ?? null,
  }))
}

async function printProviderReadback(provider, collection, staged) {
  const live = await provider.getLiveItem(collection.id, staged.id).catch(error => {
    console.log('Webflow live item diagnostic unavailable', JSON.stringify({ status: error.status ?? null, kind: error.kind ?? null }))
    return null
  })
  if (!live) return
  const changedFields = [...new Set([...Object.keys(staged.fieldData), ...Object.keys(live.fieldData)])]
    .filter(field => /^[\w-]{1,100}$/u.test(field) && !isDeepStrictEqual(staged.fieldData[field], live.fieldData[field]))
    .sort()
  const updatedDeltaMs = Date.parse(live.lastUpdated) - Date.parse(staged.lastUpdated)
  console.log('Webflow staged and live shape', JSON.stringify({
    matchedItem: staged.id === live.id, matchedLocale: staged.cmsLocaleId === live.cmsLocaleId,
    liveArchived: live.isArchived ?? null, reviewedUpdatedToLiveMs: Number.isFinite(updatedDeltaMs) ? updatedDeltaMs : null,
    changedFields, stagedFields: Object.keys(staged.fieldData).length, liveFields: Object.keys(live.fieldData).length,
  }))
}

async function confirmPublic(receipt, host, marker, title) {
  assert.equal(receipt.published, true, 'Webflow API live revision must be confirmed')
  assert(receipt.url && new URL(receipt.url).hostname === host, 'Public check stayed on the dedicated staging host')
  if (receipt.served) {
    assert.equal(receipt.public?.status, 200)
    assert.equal(receipt.public?.titleMatches, true)
    assert.equal(receipt.public?.bodyMatches, true)
  }
  for (let attempt = 0; attempt < 4; attempt++) {
    const observed = await readWebflowPublicHtml({ url: receipt.url, allowedHosts: [host] })
    const markerFound = observed.content.some(entry => entry.text.includes(marker))
    const titleMatches = observed.metadata.some(entry => entry.kind === 'title' && entry.value?.trim() === title)
    console.log('Webflow public read-only check', JSON.stringify({
      attempt: attempt + 1, status: observed.transport.status, state: observed.transport.state, markerFound, titleMatches,
    }))
    if (observed.transport.status === 200 && markerFound && titleMatches) return
    await wait(1000)
  }
  assert.fail('Item release did not reach public staging in the read-only recheck window')
}

/** Caller owns a temporary Canonry home. This smoke only publishes its new, unique item. */
export async function smokeWebflowRelease({ provider, siteId, project, collection, home, cli, api, mcpTool, stdio, hosted, observeRevision }) {
  if (process.env.WEBFLOW_TEST_RELEASE !== '1') return
  const selection = await verifiedSite(provider, siteId, collection)
  return withDesignerEdit(provider, selection, verified => releaseOne({
    provider, project, collection, home, cli, api, mcpTool, stdio, hosted, observeRevision, selection: verified,
  }))
}

async function releaseOne({ provider, project, collection, home, cli, api, mcpTool, stdio, hosted, observeRevision, selection }) {
  const beforeDesigner = await designerState(provider, selection)
  const nonce = randomBytes(12).toString('hex')
  const reference = 'canonry-release-smoke-' + nonce
  const title = 'Canonry disposable release ' + nonce
  const slug = 'canonry-release-' + nonce
  const draftBody = join(home, 'release-before.md')
  const revisedBody = join(home, 'release-after.md')
  const beforeMarker = 'First disposable evidence ' + nonce
  const afterMarker = 'Second disposable evidence ' + nonce
  await writeFile(draftBody, beforeMarker + '\n', { mode: 0o600 })
  await writeFile(revisedBody, afterMarker + '\n', { mode: 0o600 })

  const create = ['webflow', 'create-item', project, '--reference', reference, '--title', title + ' draft', '--slug', slug, '--body-file', draftBody]
  const draft = cli(create)
  const prior = cli(create)
  assert.equal(prior.itemId, draft.itemId)
  assert.equal(prior.adopted, true)
  console.log('Webflow disposable draft', JSON.stringify({
    adopted: draft.adopted, matchingCollection: draft.collectionId === collection.id, hasRevision: Boolean(draft.lastUpdated),
  }))
  assert.equal(draft.adopted, false, 'A release smoke must own a newly created item')
  assert.equal(draft.collectionId, collection.id)
  const itemId = draft.itemId
  assert.equal(prior.lastUpdated, draft.lastUpdated)
  const changed = cli(['webflow', 'update-item', project, itemId, '--expected-updated', prior.lastUpdated, '--title', title])
  assert.notEqual(changed.lastUpdated, prior.lastUpdated)
  const preview = cli(['webflow', 'preview', project, itemId])
  assert.equal(preview.lastUpdated, changed.lastUpdated)
  assert.equal(preview.comparison, 'no_live_item')
  const staged = await provider.getItem(collection.id, itemId)
  assert.equal(staged.isDraft, true)
  assert.equal(staged.fieldData.name, title)
  assert.equal(staged.lastUpdated, preview.lastUpdated)
  assert.equal(staged.lastPublished, null)
  console.log('PASS one disposable item adopted at revision 1, edited and reviewed at revision 2')
  assert.equal(staged.fieldData.slug, slug)
  assert.equal(staged.cmsLocaleId ?? null, draft.cmsLocaleId ?? null)
  let removed = false
  try {
    const first = cli(['webflow', 'publish-item', project, itemId, '--expected-updated', preview.lastUpdated, '--host', selection.host])
    printRelease('initial', first)
    if (!first.published) await printProviderReadback(provider, collection, staged)
    await confirmPublic(first, selection.host, beforeMarker, title)
    await observeRevision?.({ name: 'before', url: first.url, itemId, marker: beforeMarker, host: selection.host })
    assert.deepEqual(await designerState(provider, selection), beforeDesigner)

    const stagedAfterPublish = cli(['webflow', 'preview', project, itemId])
    const edited = cli(['webflow', 'update-item', project, itemId, '--expected-updated',
      stagedAfterPublish.lastUpdated, '--body-file', revisedBody])
    const updated = cli(['webflow', 'preview', project, itemId])
    assert.equal(updated.lastUpdated, edited.lastUpdated)
    const reviewed = await provider.getItem(collection.id, itemId)
    const second = await mcpTool(hosted, 'publish_item', { project, itemId, expectedUpdated: updated.lastUpdated, host: selection.host })
    printRelease('body revision', second)
    if (!second.published) await printProviderReadback(provider, collection, reviewed)
    await confirmPublic(second, selection.host, afterMarker, title)
    await observeRevision?.({ name: 'after', url: second.url, itemId, marker: afterMarker, host: selection.host })
    assert.deepEqual(await designerState(provider, selection), beforeDesigner)

    const receipt = await mcpTool(stdio, 'unpublish_item', { project, itemId, host: selection.host })
    removed = receipt.unpublished
    console.log('Webflow withdrawal receipt', JSON.stringify({
      submission: receipt.submission, unpublished: removed, hasStaged: Boolean(receipt.staged), hasLive: Boolean(receipt.current),
    }))
    assert.equal(removed, true)
    const item = await api(project, 'items/' + itemId + '?' + new URLSearchParams({ collection: collection.id, source: 'both' }))
    assert.equal(item.live, null)
    assert.equal(item.staged?.id, itemId)
    assert.deepEqual(await designerState(provider, selection), beforeDesigner)
    console.log('PASS item-only Webflow staging publication. API/public receipts',
      [first, second].map(({ published, served, public: observed }) => [published, served, observed?.attempts ?? 0]),
      'Designer edit stayed staged. Item unpublished and staged ID retained.')
  } finally {
    if (!removed) cli(['webflow', 'unpublish-item', project, itemId, '--host', selection.host])
  }
}
