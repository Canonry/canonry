import { createHash } from 'node:crypto'
import {
  inspectWebflowImage, providerError, redactKnownSecrets, unknownOutcome, validationError, webflowAltState,
  WEBFLOW_MAX_IMAGE_BASE64, WEBFLOW_MAX_IMAGE_BYTES, type WebflowUploadAssetRequest, type WebflowUploadedAsset,
} from '@canonry/canonry-contracts'
import type { WebflowAsset, WebflowAssetUpload, WebflowClient } from '@canonry/canonry-integration-webflow'
import type { GuardedFetch } from './guarded-fetch.js'

const buckets = new Set(['webflow-prod-assets', 'webflow-dev-assets'])
const cdnHosts = new Set(['cdn.prod.website-files.com', 'cdn.dev.website-files.com', 'assets.website-files.com',
  'dev-assets.website-files.com', 'assets-global.website-files.com', 'uploads-ssl.webflow.com'])
const s3Host = /^s3(?:[.-][a-z]{2}-[a-z]+-\d+)?\.amazonaws\.com$/u

function isSecureAssetUrl(url: URL) {
  return url.protocol === 'https:' && !url.port && !url.username && !url.password && !url.search && !url.hash
}

function storageEndpoint(url: URL): { bucket: string; key: string | null } | null {
  if (!isSecureAssetUrl(url)) return null
  const path = decodeAssetPath(url)
  if (s3Host.test(url.hostname)) {
    if (path?.includes('/')) {
      const slash = path.indexOf('/')
      return { bucket: path.slice(0, slash), key: path.slice(slash + 1) }
    }
    const root = /^\/([a-z0-9-]+)\/?$/u.exec(url.pathname)
    return root?.[1] ? { bucket: root[1], key: null } : null
  }
  const dot = url.hostname.indexOf('.')
  if (dot > 0 && s3Host.test(url.hostname.slice(dot + 1)) && (path !== null || url.pathname === '/')) {
    return { bucket: url.hostname.slice(0, dot), key: path }
  }
  return null
}

function decodeAssetPath(url: URL): string | null {
  try {
    const decoded = decodeURIComponent(url.pathname.slice(1))
    return validAssetPath(decoded) ? decoded : null
  } catch {
    return null
  }
}

function validAssetPath(path: string) {
  return path.split('/').every(part => part && part !== '.' && part !== '..') && !/[\\\p{Cc}]/u.test(path)
}

function siteKey(path: string, siteId: string) {
  return path.startsWith(siteId + '/')
}

/** Verify each download target before DNS. CDN redirects remain scoped to this site's paths. */
export function webflowHostedAssetUrl(value: string | null | undefined, siteId: string): URL | null {
  const url = value ? URL.parse(value) : null
  if (!url || !isSecureAssetUrl(url)) return null
  const storage = storageEndpoint(url)
  if (storage?.key && buckets.has(storage.bucket) && siteKey(storage.key, siteId)) return url
  const path = decodeAssetPath(url)
  return path && siteKey(path, siteId) && cdnHosts.has(url.hostname) ? url : null
}

/** CMS copy URLs are evidence only. Asset transfer still requires the connected site's path. */
export function webflowCmsImageUrl(value: string | undefined): URL | null {
  const url = value ? URL.parse(value) : null
  return url && isSecureAssetUrl(url) && cdnHosts.has(url.hostname)
    && !/%2f/iu.test(url.pathname) && decodeAssetPath(url) ? url : null
}

export function matchesWebflowCmsImageCopy(observed: { fileId: string; url?: string }, source: { fileId: string; url?: string }): boolean {
  if (!source.url || !observed.url) return false
  if (observed.fileId === source.fileId) return observed.url === source.url
  const copy = webflowCmsImageUrl(observed.url)
  if (!copy || !/^[a-f\d]{24}$/i.test(observed.fileId)) return false

  // The connected library URL was already checked before the write.
  const original = new URL(source.url)
  const originalName = decodeAssetPath(original)?.split('/').at(-1)
  const copyPath = decodeAssetPath(copy)?.split('/')
  return Boolean(originalName?.startsWith(source.fileId + '_') && copyPath && copyPath.length >= 2
    && copyPath.at(-1) === observed.fileId + '_' + originalName)
}

function signedTarget(receipt: WebflowAssetUpload, siteId: string, secrets: readonly string[]) {
  const url = URL.parse(receipt.uploadUrl)
  const storage = url && storageEndpoint(url)
  const fields = Object.entries(receipt.uploadDetails)
  const { bucket, key } = receipt.uploadDetails
  const checks = {
    secureUrl: url !== null && isSecureAssetUrl(url),
    recognizedEndpoint: storage !== null,
    approvedBucket: storage !== null && buckets.has(storage.bucket),
    bucketRoot: storage?.key === null,
    bucketFieldMatches: !Object.hasOwn(receipt.uploadDetails, 'bucket') || bucket === storage?.bucket,
    hasMetadataKey: Boolean(key),
    siteScopedKey: Boolean(key && siteKey(key, siteId) && validAssetPath(key)),
    objectKeyMatches: storage !== null && (storage.key === null || storage.key === key),
    formWithinLimits: fields.length <= 32 && !fields.some(([name]) => name.toLowerCase() === 'file')
      && fields.reduce((length, [name, value]) => length + name.length + value.length, 0) <= 48 * 1024,
    secretFree: redactKnownSecrets(receipt.uploadUrl, secrets) === receipt.uploadUrl
      && fields.every(([name, value]) => redactKnownSecrets(name + value, secrets) === name + value),
  }
  const { approvedBucket, bucketFieldMatches, siteScopedKey, objectKeyMatches, formWithinLimits, secretFree } = checks
  const target = approvedBucket && bucketFieldMatches && siteScopedKey && objectKeyMatches && formWithinLimits && secretFree ? url : null
  return { target, checks }
}

function fail(assetId: string, message: string) {
  return providerError(message, { kind: 'upstream', assetId })
}

async function downloadHash(response: Response, expected: Buffer): Promise<string | null> {
  const reader = response.body?.getReader()
  if (!reader) return null
  const hash = createHash('md5')
  const maxBytes = expected.byteLength
  let count = 0
  try {
    if (!response.ok || Number(response.headers.get('content-length')) > maxBytes) return null
    for (;;) {
      const chunk = await reader.read()
      if (chunk.done) return count === maxBytes ? hash.digest('hex') : null
      const end = count + chunk.value.byteLength
      if (end > maxBytes || !expected.subarray(count, end).equals(chunk.value)) return null
      count = end
      hash.update(chunk.value)
    }
  } finally {
    await reader.cancel().catch(() => {})
  }
}

export async function uploadWebflowImage(args: {
  client: WebflowClient
  siteId: string
  token: string
  input: WebflowUploadAssetRequest
  transfer: GuardedFetch
  assertCurrent: () => void
  onMetadataCreated: (assetId: string) => void
}): Promise<WebflowUploadedAsset> {
  const { client, siteId, token, input, transfer, assertCurrent, onMetadataCreated } = args
  const secrets = [token, encodeURIComponent(token)]
  if (input.dataBase64.length > WEBFLOW_MAX_IMAGE_BASE64) throw validationError('The image exceeds Webflow’s 4 MB limit.')
  const bytes = Buffer.from(input.dataBase64, 'base64')
  if (bytes.byteLength > WEBFLOW_MAX_IMAGE_BYTES) throw validationError('The image exceeds Webflow’s 4 MB limit.')
  const image = inspectWebflowImage(bytes, input.fileName)
  if (bytes.toString('base64') !== input.dataBase64 || !image) {
    throw validationError('Use a properly named JPEG, PNG or WebP image within Webflow’s 4 MB limit.')
  }
  const proposedText = JSON.stringify([input.fileName, input.alt, input.folderId])
  if (redactKnownSecrets(proposedText, secrets) !== proposedText) {
    throw validationError('Asset settings must not contain the site credential.')
  }

  const md5 = createHash('md5').update(bytes).digest('hex')
  assertCurrent()
  const receipt = await client.createAssetMetadata({
    fileName: input.fileName, fileHash: md5, parentFolder: input.folderId,
    size: bytes.byteLength, width: image.width, height: image.height,
  })
  // Only an opaque provider resource identifier can cross the error boundary.
  const assetId = /^[a-f\d]{24}$/i.test(receipt.id) ? receipt.id : null
  if (!assetId || redactKnownSecrets(assetId, secrets) !== assetId) {
    throw providerError('Webflow returned an invalid asset identity.', { kind: 'upstream' })
  }
  onMetadataCreated(assetId)
  const { target, checks } = signedTarget(receipt, siteId, secrets)
  if (!target) {
    throw providerError('Webflow returned an upload target outside this site’s approved asset storage.', {
      kind: 'upstream', assetId, targetChecks: checks,
    })
  }
  const form = new FormData()
  for (const [name, value] of Object.entries(receipt.uploadDetails)) form.append(name, value)
  form.append('file', new Blob([new Uint8Array(bytes)], { type: image.mimeType }), input.fileName)

  assertCurrent()
  let storageStatus: number
  try {
    const response = await transfer(target, {
      method: 'POST', body: form, redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(20_000),
    }, { allowTarget: url => url.href === target.href })
    storageStatus = response.status
    await response.body?.cancel().catch(() => {})
  } catch {
    throw unknownOutcome('Webflow did not confirm the storage upload. Check the asset before uploading again.', { assetId })
  }
  if (storageStatus >= 500 || storageStatus === 408 || (storageStatus >= 300 && storageStatus < 400)) {
    throw unknownOutcome('Webflow did not confirm the storage upload. Check the asset before uploading again.', { assetId })
  }
  if (storageStatus < 200 || storageStatus >= 300) throw fail(assetId, 'Webflow asset storage rejected the upload.')

  const confirm = (asset: WebflowAsset): URL => {
    const hostedUrl = webflowHostedAssetUrl(asset.hostedUrl, siteId)
    if (asset.id !== assetId || asset.siteId !== siteId || !hostedUrl
      || redactKnownSecrets(hostedUrl.href, secrets) !== hostedUrl.href
      || (asset.contentType && asset.contentType !== image.mimeType)
      || (asset.size !== undefined && asset.size !== bytes.byteLength)) {
      throw fail(assetId, 'The asset read-back did not match the connected site or expected image.')
    }
    return hostedUrl
  }
  assertCurrent()
  let asset = await client.getAsset(assetId)
  const hosted = confirm(asset)
  let actual: string | null
  try {
    const response = await transfer(hosted, { method: 'GET', credentials: 'omit', signal: AbortSignal.timeout(12_000) },
      { allowTarget: url => Boolean(webflowHostedAssetUrl(url.href, siteId))
        && redactKnownSecrets(url.href, secrets) === url.href })
    actual = await downloadHash(response, bytes)
  } catch {
    throw fail(assetId, 'The uploaded image could not be downloaded for integrity verification.')
  }
  if (actual !== md5) throw fail(assetId, 'The downloaded asset did not match the uploaded image MD5.')

  if (input.alt !== undefined && asset.altText !== input.alt) {
    assertCurrent()
    await client.setAssetAlt(assetId, input.alt)
    asset = await client.getAsset(assetId)
    if (confirm(asset).href !== hosted.href || asset.altText !== input.alt) {
      throw fail(assetId, 'Webflow did not verify the requested library alt on read-back.')
    }
  }
  assertCurrent()
  const libraryAlt = typeof asset.altText === 'string' ? redactKnownSecrets(asset.altText, secrets) : null
  return {
    id: assetId, siteId, fileName: input.fileName, hostedUrl: hosted.href, ...image,
    size: bytes.byteLength, libraryAlt, libraryAltState: webflowAltState(libraryAlt),
    folderId: asset.folderId && /^[a-f\d]{24}$/i.test(asset.folderId) && redactKnownSecrets(asset.folderId, secrets) === asset.folderId
      ? asset.folderId : input.folderId ?? null,
    variants: asset.variants?.flatMap(variant => {
      const url = webflowHostedAssetUrl(variant.hostedUrl, siteId)
      if (!url || redactKnownSecrets(url.href, secrets) !== url.href) return []
      return [{ hostedUrl: url.href, format: variant.format ? redactKnownSecrets(variant.format, secrets) : null,
        width: variant.width && Number.isSafeInteger(variant.width) && variant.width > 0 ? variant.width : null,
        height: variant.height && Number.isSafeInteger(variant.height) && variant.height > 0 ? variant.height : null }]
    }) ?? [],
    md5, verifiedAt: new Date().toISOString(),
  }
}
