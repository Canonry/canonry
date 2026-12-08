import { createHash } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import { createWebflowClient } from '@canonry/canonry-integration-webflow'
import { uploadWebflowImage } from '../src/webflow-asset-upload.js'

const siteId = '6258612d1ee792848f805dcf'
const assetId = '660d907ab9e91e3e9f56385e'
const token = 'provider-webflow+key/canary='
const hostedUrl = `https://cdn.prod.website-files.com/${siteId}/${assetId}_sample.png`
const key = `${siteId}/${assetId}_sample.png`
const signedUrl = `https://s3.amazonaws.com/webflow-prod-assets/${key}`
const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==', 'base64')
const formFields = { key, bucket: 'webflow-prod-assets', Policy: 'private-policy', 'X-Amz-Signature': 'private-signature', 'content-type': 'image/png' }
const call = { fileName: 'sample.png', dataBase64: bytes.toString('base64'), alt: '' }

function fixture({ uploadUrl = signedUrl, download = bytes, metadataKey = key, policy = formFields.Policy }:
{ uploadUrl?: string; download?: Buffer; metadataKey?: string; policy?: string } = {}) {
  const fields = { ...formFields, key: metadataKey, Policy: policy }
  let altText: string | null = null
  const official = vi.fn(async (input: string | URL, init?: RequestInit) => {
    const pathname = new URL(input).pathname
    expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${token}`)
    if (pathname === `/v2/sites/${siteId}/assets`) {
      expect(init?.method).toBe('POST')
      expect(JSON.parse(String(init?.body))).toEqual({
        fileName: call.fileName, fileHash: createHash('md5').update(bytes).digest('hex'), size: bytes.length, width: 1, height: 1,
      })
      return Response.json({ id: assetId, uploadUrl, uploadDetails: fields })
    }
    expect(pathname).toBe(`/v2/assets/${assetId}`)
    if (init?.method === 'PATCH') altText = JSON.parse(String(init.body)).altText
    return Response.json({ id: assetId, siteId, hostedUrl, originalFileName: call.fileName,
      contentType: 'image/png', size: bytes.length, altText })
  })
  const transfer = vi.fn(async (url: string | URL, init?: RequestInit, policy?: import('../src/guarded-fetch.js').GuardedFetchRequestPolicy) => {
    expect(new Headers(init?.headers).get('authorization')).toBeNull()
    expect(new Headers(init?.headers).get('cookie')).toBeNull()
    if (String(url) === uploadUrl) {
      expect(init?.method).toBe('POST')
      expect(init?.redirect).toBe('error')
      const form = init?.body as FormData
      expect([...form.entries()].slice(0, -1)).toEqual(Object.entries(fields))
      const file = form.get('file') as File
      expect(file.name).toBe(call.fileName)
      expect(Buffer.from(await file.arrayBuffer())).toEqual(bytes)
      return new Response(null, { status: 201 })
    }
    expect(String(url)).toBe(hostedUrl)
    expect(policy?.allowTarget?.(new URL(hostedUrl.replace('cdn.prod.website-files.com', 'uploads-ssl.webflow.com')))).toBe(true)
    expect(policy?.allowTarget?.(new URL('https://127.0.0.1/private'))).toBe(false)
    expect(policy?.allowTarget?.(new URL(hostedUrl.replace(siteId, 'aaaaaaaaaaaaaaaaaaaaaaaa')))).toBe(false)
    return new Response(new Uint8Array(download), { headers: { 'Content-Type': 'image/png' } })
  })
  const client = createWebflowClient({ siteId, token, fetchImpl: official })
  const run = (input = call) => uploadWebflowImage({ client, siteId, token, input, transfer, assertCurrent() {}, onMetadataCreated() {} })
  return { run, official, transfer }
}

it('refuses a 5 MB PNG and path-like filenames before any network requests', async () => {
  const { run, official, transfer } = fixture()
  const large = Buffer.alloc(5 * 1024 * 1024)
  bytes.copy(large)
  await expect(run({ ...call, dataBase64: large.toString('base64') })).rejects.toMatchObject({ statusCode: 400 })
  await expect(run({ ...call, fileName: '../hero.png' })).rejects.toMatchObject({ statusCode: 400 })
  expect(official).not.toHaveBeenCalled()
  expect(transfer).not.toHaveBeenCalled()
})

it('uploads the exact signed form then verifies original bytes and an explicitly empty asset alt', async () => {
  const { run, transfer } = fixture()
  const result = await run()
  expect(result).toMatchObject({ id: assetId, libraryAlt: '', libraryAltState: 'empty',
    size: bytes.length, width: 1, height: 1, format: 'png', hostedUrl })
  expect(transfer).toHaveBeenCalledTimes(2)
  expect(JSON.stringify(result)).not.toMatch(/private-policy|private-signature|webflow-prod-assets/)
  expect(JSON.stringify(result)).not.toContain(token)
})

it.each([
  'https://s3.amazonaws.com/webflow-prod-assets',
  'https://s3.amazonaws.com/webflow-prod-assets/',
  'https://webflow-prod-assets.s3.us-east-1.amazonaws.com/',
])('accepts a signed bucket root and verifies the uploaded image at %s', async uploadUrl => {
  const { run, transfer } = fixture({ uploadUrl })
  await expect(run()).resolves.toMatchObject({ id: assetId, hostedUrl })
  expect(transfer.mock.calls.map(([url]) => String(url))).toEqual([uploadUrl, hostedUrl])
})

it('refuses an approved bucket root with an object key outside the connected site', async () => {
  const { run, transfer } = fixture({
    uploadUrl: 'https://webflow-prod-assets.s3.amazonaws.com/',
    metadataKey: 'aaaaaaaaaaaaaaaaaaaaaaaa/sample.png',
  })
  await expect(run()).rejects.toMatchObject({
    details: { targetChecks: { approvedBucket: true, bucketRoot: true, siteScopedKey: false } },
  })
  expect(transfer).not.toHaveBeenCalled()
})

it('refuses the percent-encoded site credential in a signed storage form', async () => {
  const { run, transfer } = fixture({ policy: encodeURIComponent(token) })
  await expect(run()).rejects.toMatchObject({ details: { targetChecks: { secretFree: false } } })
  expect(transfer).not.toHaveBeenCalled()
})

it('refuses an untrusted upload target before sending any signed form fields', async () => {
  const { run, transfer } = fixture({ uploadUrl: 'https://webflow-prod-assets.s3.amazonaws.com.attacker.test/upload' })
  await expect(run()).rejects.toMatchObject({ details: { kind: 'upstream', assetId } })
  expect(transfer).not.toHaveBeenCalled()
})

it.each(['transport', 'upstream'] as const)('preserves the asset ID after an unconfirmed %s storage write', async failure => {
  const { run, official, transfer } = fixture()
  transfer.mockImplementationOnce(async () => {
    if (failure === 'transport') throw new TypeError(formFields.Policy)
    return new Response(formFields.Policy, { status: 503 })
  })

  const error = await run().catch((err: unknown) => err)
  expect(error).toMatchObject({ code: 'UNKNOWN_OUTCOME', details: { assetId } })
  expect(JSON.stringify(error)).not.toContain(formFields.Policy)
  expect(transfer).toHaveBeenCalledTimes(1)
  expect(official).toHaveBeenCalledTimes(1)
})

it('names the asset on an MD5 mismatch and leaves its library alt unchanged', async () => {
  const corrupted = Buffer.from(bytes)
  corrupted[corrupted.length - 1] = corrupted[corrupted.length - 1]! ^ 1
  const { run, official } = fixture({ download: corrupted })
  await expect(run()).rejects.toMatchObject({ details: { kind: 'upstream', assetId } })
  expect(official.mock.calls.map(([, request]) => request?.method)).toEqual(['POST', 'GET'])
})
