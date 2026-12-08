import { z } from 'zod'
import { detectImageMimeType } from './image-bytes.js'

export const WEBFLOW_MAX_IMAGE_BYTES = 4 * 1024 * 1024
export const WEBFLOW_MAX_IMAGE_BASE64 = Math.ceil(WEBFLOW_MAX_IMAGE_BYTES / 3) * 4
export const webflowUploadAssetRequestSchema = z.strictObject({
  fileName: z.string().min(1).max(99),
  dataBase64: z.string().min(4).max(WEBFLOW_MAX_IMAGE_BASE64),
  alt: z.string().max(1000).optional(),
  folderId: z.string().regex(/^[a-f\d]{24}$/i).optional(),
})
export type WebflowUploadAssetRequest = z.infer<typeof webflowUploadAssetRequestSchema>

export const webflowAltStateSchema = z.enum(['missing', 'empty', 'text'])
export function webflowAltState(value: string | null | undefined): z.infer<typeof webflowAltStateSchema> {
  return value == null ? 'missing' : value === '' ? 'empty' : 'text'
}
const variant = z.object({
  hostedUrl: z.string(), format: z.string().nullable(),
  width: z.number().int().positive().nullable(), height: z.number().int().positive().nullable(),
})
export const webflowUploadedAssetSchema = z.object({
  id: z.string(), siteId: z.string(), fileName: z.string(), hostedUrl: z.string(),
  format: z.enum(['png', 'jpeg', 'webp']), mimeType: z.enum(['image/png', 'image/jpeg', 'image/webp']),
  size: z.number().int().positive(), width: z.number().int().positive(), height: z.number().int().positive(),
  libraryAlt: z.string().nullable(), libraryAltState: webflowAltStateSchema,
  variants: z.array(variant), folderId: z.string().nullable(),
  md5: z.string(), verifiedAt: z.iso.datetime(),
})
export type WebflowUploadedAsset = z.infer<typeof webflowUploadedAssetSchema>

const mimeByExtension: Readonly<Partial<Record<string, WebflowUploadedAsset['mimeType']>>> = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
}

function jpegDimensions(data: DataView) {
  for (let index = 2; index + 8 < data.byteLength;) {
    if (data.getUint8(index++) !== 0xff) return null
    while (index < data.byteLength && data.getUint8(index) === 0xff) index++
    if (index + 7 >= data.byteLength) return null
    const marker = data.getUint8(index++)
    if (marker === 0xda || marker === 0xd9) return null
    const length = data.getUint16(index)
    if (length < 2 || index + length > data.byteLength) return null
    if (length >= 8 && [0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker)) {
      return { width: data.getUint16(index + 5), height: data.getUint16(index + 3) }
    }
    index += length
  }
  return null
}

function webpDimensions(data: DataView) {
  const kind = data.getUint32(12)
  if (kind === 0x56503858 && data.byteLength >= 30) {
    // VP8X stores each canvas dimension minus one in three little-endian bytes.
    const dimension = (offset: number) => 1 + data.getUint16(offset, true) + (data.getUint8(offset + 2) << 16)
    return { width: dimension(24), height: dimension(27) }
  }
  if (kind === 0x5650384c && data.byteLength >= 25 && data.getUint8(20) === 0x2f) {
    const bits = data.getUint32(21, true)
    return { width: 1 + (bits & 0x3fff), height: 1 + ((bits >>> 14) & 0x3fff) }
  }
  if (kind === 0x56503820 && data.byteLength >= 30 && data.getUint16(23) === 0x9d01 && data.getUint8(25) === 0x2a) {
    return { width: data.getUint16(26, true) & 0x3fff, height: data.getUint16(28, true) & 0x3fff }
  }
  return null
}

export function inspectWebflowImage(bytes: Uint8Array, fileName: string):
  { mimeType: WebflowUploadedAsset['mimeType']; format: WebflowUploadedAsset['format']; width: number; height: number } | null {
  if (fileName.length > 99 || fileName !== fileName.trim() || fileName.startsWith('.') || /[\\/:"%?#\p{Cc}]/u.test(fileName)
    || bytes.byteLength < 24 || bytes.byteLength > WEBFLOW_MAX_IMAGE_BYTES) return null
  const detected = detectImageMimeType(bytes)
  const suffix = fileName.slice(fileName.lastIndexOf('.')).toLowerCase()
  const mimeType = mimeByExtension[suffix]
  if (!mimeType || fileName.lastIndexOf('.') <= 0 || mimeType !== detected) return null
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const dimensions = mimeType === 'image/jpeg' ? jpegDimensions(data)
    : mimeType === 'image/webp' ? webpDimensions(data)
      : data.getUint32(12) === 0x49484452 && data.getUint32(8) === 13
        ? { width: data.getUint32(16), height: data.getUint32(20) } : null
  if (!dimensions || dimensions.width < 1 || dimensions.height < 1 || dimensions.width > 100_000 || dimensions.height > 100_000) return null
  return { ...dimensions, mimeType, format: mimeType === 'image/jpeg' ? 'jpeg' : mimeType === 'image/webp' ? 'webp' : 'png' }
}

export const webflowCmsImageAssignmentSchema = z.strictObject({
  slug: z.string().min(1).max(256).regex(/^[a-z\d]+(?:-[a-z\d]+)*$/),
  assetId: z.string().regex(/^[a-f\d]{24}$/i),
  alt: z.string().max(1000).optional(),
})
export const webflowCmsImageValueSchema = z.object({
  fileId: z.string().min(1),
  url: z.string().optional(),
  alt: z.string().nullish(),
})
export type WebflowCmsImageValue = z.infer<typeof webflowCmsImageValueSchema>
export const webflowImagePlacementSchema = z.object({
  locator: z.string(),
  assetId: z.string().nullable().describe('Verified source library asset ID, when known.'),
  fileId: z.string().nullable().describe('File ID observed on the CMS placement.'),
  url: z.string().nullable(),
  alt: z.string().nullable(), altState: webflowAltStateSchema,
  libraryAlt: z.string().nullable().optional(), libraryAltState: webflowAltStateSchema.optional(),
})
export type WebflowImagePlacement = z.infer<typeof webflowImagePlacementSchema>
