import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { deflateSync } from 'node:zlib'
import { join } from 'node:path'
import { createGuardedFetch } from '../packages/api-routes/src/guarded-fetch.js'
import { webflowHostedAssetUrl } from '../packages/api-routes/src/webflow-asset-upload.js'
import { createWebflowClient } from '../packages/integration-webflow/src/index.js'

function pngChunk(tag, data) {
  const chunk = Buffer.concat([Buffer.from(tag, 'ascii'), data])
  let crc = 0xffffffff
  for (const byte of chunk) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0)
  }
  const length = Buffer.alloc(4)
  const checksum = Buffer.alloc(4)
  length.writeUInt32BE(data.length)
  checksum.writeUInt32BE((crc ^ 0xffffffff) >>> 0)
  return Buffer.concat([length, chunk, checksum])
}

function stagingPng() {
  // Random RGB avoids matching a reservation left by a prior smoke attempt.
  const ihdr = Buffer.from('00000001000000010802000000', 'hex')
  const row = Buffer.concat([Buffer.from([0]), randomBytes(3)])
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    pngChunk('IHDR', ihdr), pngChunk('IDAT', deflateSync(row)), pngChunk('IEND', Buffer.alloc(0)),
  ])
}

// This opt-in writes only to the dedicated staging asset library and optional draft.
// A successful run leaves its disposable asset and draft for independent inspection.
export async function smokeWebflowAssets({ siteId, token, home, cli, tool, stdio, hosted }) {
  assert.equal(process.env.WEBFLOW_TEST_ALLOW_ASSET_WRITES, siteId, 'Confirm the dedicated site ID explicitly')
  const shortName = process.env.WEBFLOW_TEST_STAGING_SHORT_NAME
  assert(shortName, 'Set WEBFLOW_TEST_STAGING_SHORT_NAME for the disposable site')
  const guarded = createGuardedFetch({ honorErrorRedirect: true })
  const provider = createWebflowClient({ siteId, token, fetchImpl: guarded })
  const site = await provider.getSite()
  assert.equal(site.id, siteId)
  assert.equal(site.shortName, shortName)
  assert.deepEqual(site.customDomains ?? [], [], 'Use a staging-only site with no custom domains')
  const project = 'simple'
  const cover = process.env.WEBFLOW_TEST_ASSET_COVER_FIELD
  const decorative = process.env.WEBFLOW_TEST_ASSET_DECORATIVE_FIELD
  if (cover || decorative) {
    assert(cover && decorative && cover !== decorative, 'Name two distinct staging Image fields')
    assert.equal(process.env.WEBFLOW_TEST_ALLOW_DRAFT_WRITES, '1', 'Approve a new disposable draft explicitly')
  }
  const png = stagingPng()
  const reference = 'canonry-asset-' + randomBytes(7).toString('hex')
  const path = join(home, reference + '.png')
  await writeFile(path, png, { mode: 0o600 })
  const alt = 'Canonry staging library alt'
  console.log('PASS dedicated staging site and image field opt-ins')
  const asset = cli(['webflow', 'upload-asset', project, '--file', path, '--alt', alt])
  assert(asset.siteId === siteId && asset.libraryAlt === alt && asset.libraryAltState === 'text')
  assert(asset.width === 1 && asset.height === 1 && asset.size === png.length)
  assert.equal(asset.md5, createHash('md5').update(png).digest('hex'))
  const hostedAsset = webflowHostedAssetUrl(asset.hostedUrl, siteId)
  assert(hostedAsset)
  const response = await guarded(hostedAsset, { credentials: 'omit', signal: AbortSignal.timeout(12000) }, {
    allowTarget: url => Boolean(webflowHostedAssetUrl(url.href, siteId)),
  })
  assert.equal(response.status, 200)
  const reader = response.body?.getReader()
  assert(reader)
  const chunks = []
  let length = 0
  try {
    for (;;) {
      const chunk = await reader.read()
      if (chunk.done) break
      length += chunk.value.length
      assert(length <= png.length, 'Unexpected asset byte length')
      chunks.push(chunk.value)
    }
  } finally {
    await reader.cancel().catch(() => {})
  }
  assert.deepEqual(Buffer.concat(chunks), png)
  assert.equal((await provider.getAsset(asset.id)).altText, alt)

  console.log('PASS Webflow asset upload, byte-for-byte verification, and library alt.')
  if (cover || decorative) {
    const collection = process.env.WEBFLOW_TEST_COLLECTION
    assert(collection, 'Name the mapped disposable staging collection')
    const mapping = cli(['webflow', 'onboard', project, '--collection', collection])
    assert(mapping.collection?.id, 'Apply the disposable collection mapping before the asset smoke')
    const details = await provider.getCollection(mapping.collection.id)
    assert([cover, decorative].every(slug => details.fields.some(field => field.slug === slug && field.type === 'Image' && field.isEditable !== false)))
    const body = join(home, reference + '.md')
    await writeFile(body, 'Disposable staging asset attachment.\n', { mode: 0o600 })
    const draft = cli(['webflow', 'create-item', project, '--reference', reference, '--title', 'Disposable asset smoke',
      '--slug', reference, '--body-file', body, '--image', cover + '=asset:' + asset.id,
      '--image', decorative + '=asset:' + asset.id, '--image-alt', cover + '=Cover placement', '--image-alt', decorative + '='])
    const observed = await provider.getItem(draft.collectionId, draft.itemId)
    assert.equal(observed.isDraft, true)
    const coverField = observed.fieldData[cover]
    const decorativeField = observed.fieldData[decorative]
    assert.match(coverField.fileId, /^[a-f0-9]{24}$/i)
    assert.equal(decorativeField.fileId, coverField.fileId)
    assert.equal(coverField.alt, 'Cover placement')
    assert.equal(decorativeField.alt, '')
    // Webflow rehosts the library file under a CMS file ID. Compare with the
    // exact library basename as well as the separately observed CMS fields.
    const basename = url => decodeURIComponent(new URL(url).pathname.split('/').at(-1))
    const sourceName = basename(asset.hostedUrl)
    for (const [slug, field, altState] of [[cover, coverField, 'text'], [decorative, decorativeField, 'empty']]) {
      const recorded = draft.imagePlacements.find(row => row.locator === 'fieldData/' + slug)
      assert.equal(recorded.assetId, asset.id)
      assert.equal(recorded.fileId, field.fileId)
      assert.equal(recorded.url, field.url)
      assert.equal(recorded.altState, altState)
      assert.equal(recorded.libraryAlt, alt)
      assert.equal(basename(field.url), field.fileId === asset.id ? sourceName : field.fileId + '_' + sourceName)
    }
    for (const mcp of [stdio, hosted]) {
      const preview = await tool(mcp, 'preview', { project, itemId: draft.itemId })
      assert(preview.imagePlacements.some(row => row.locator === 'fieldData/' + decorative
        && row.fileId === decorativeField.fileId && row.altState === 'empty' && row.url === decorativeField.url))
      assert(preview.imagePlacements.some(row => row.locator === 'fieldData/' + cover
        && row.fileId === coverField.fileId && row.alt === 'Cover placement' && row.url === coverField.url))
    }
    assert.equal((await provider.getAsset(asset.id)).altText, alt)
    console.log('PASS staged placements. One asset, independent cover and decorative alt.')
  }
}
