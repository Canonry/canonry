import { validationError, type WebAnalyticsField, type WebAnalyticsProviderDescriptor } from '@canonry/canonry-contracts'
import type { WebAnalyticsConnection } from './types.js'

/** Longest value a credential or setting may hold. */
const MAX_FIELD_CHARS = 1_000

function fieldValue(descriptor: WebAnalyticsProviderDescriptor, field: WebAnalyticsField, raw: string | undefined): string | undefined {
  const value = raw?.trim()
  if (!value) return undefined
  if (value.length > MAX_FIELD_CHARS) {
    throw validationError(`${descriptor.displayName} ${field.key} is longer than ${MAX_FIELD_CHARS} characters.`, { field: field.key })
  }
  if (field.kind === 'choice') {
    const options = field.options ?? []
    const match = options.find(option => option.toLowerCase() === value.toLowerCase())
    if (!match) {
      throw validationError(`${descriptor.displayName} ${field.key} must be one of: ${options.join(', ')}.`, { field: field.key, allowed: options })
    }
    return match
  }
  return value
}

function rejectUnknownKeys(descriptor: WebAnalyticsProviderDescriptor, kind: 'credential' | 'setting', fields: readonly WebAnalyticsField[], given: Record<string, string>): void {
  const known = new Set(fields.map(field => field.key))
  const unknown = Object.keys(given).filter(key => !known.has(key)).sort()
  if (unknown.length > 0) {
    throw validationError(
      `Unknown ${kind}${unknown.length > 1 ? 's' : ''} for ${descriptor.displayName}: ${unknown.join(', ')}. Expected: ${[...known].join(', ') || 'none'}.`,
      { provider: descriptor.id, unknown, expected: [...known] },
    )
  }
}

/**
 * Check a connect request against the provider's descriptor: every required
 * credential present, no unknown key, choices among their options. Settings
 * the request leaves out take their default, so the stored connection names
 * every setting and a later change of default never changes what an existing
 * connection counts.
 */
export function resolveWebAnalyticsConnection(
  descriptor: WebAnalyticsProviderDescriptor,
  input: { credentials: Record<string, string>; settings?: Record<string, string> },
): WebAnalyticsConnection {
  rejectUnknownKeys(descriptor, 'credential', descriptor.credentials, input.credentials)
  rejectUnknownKeys(descriptor, 'setting', descriptor.settings, input.settings ?? {})

  const credentials: Record<string, string> = {}
  for (const field of descriptor.credentials) {
    const value = fieldValue(descriptor, field, input.credentials[field.key])
    if (value === undefined) {
      if (field.required) throw validationError(`${descriptor.displayName} ${field.key} is required.`, { field: field.key })
      continue
    }
    credentials[field.key] = value
  }

  const settings: Record<string, string> = {}
  for (const field of descriptor.settings) {
    const value = fieldValue(descriptor, field, input.settings?.[field.key]) ?? field.default
    if (value === undefined) {
      if (field.required) throw validationError(`${descriptor.displayName} ${field.key} is required.`, { field: field.key })
      continue
    }
    settings[field.key] = value
  }
  return { credentials, settings }
}

/**
 * Whether a reconnect points at different data: a field marked
 * `identifiesSource` changed. The counts stored from the old source must then
 * go, since rows record no source of their own.
 */
export function webAnalyticsSourceChanged(
  descriptor: WebAnalyticsProviderDescriptor,
  before: WebAnalyticsConnection,
  after: WebAnalyticsConnection,
): boolean {
  const credentialChanged = descriptor.credentials.some(field => field.identifiesSource && before.credentials[field.key] !== after.credentials[field.key])
  const settingChanged = descriptor.settings.some(field => field.identifiesSource && before.settings[field.key] !== after.settings[field.key])
  return credentialChanged || settingChanged
}

/** The non-secret settings of a stored connection, every declared setting present. */
export function publicSettings(descriptor: WebAnalyticsProviderDescriptor, connection: WebAnalyticsConnection): Record<string, string> {
  const settings: Record<string, string> = {}
  for (const field of descriptor.settings) {
    const value = connection.settings[field.key] ?? field.default
    if (value !== undefined) settings[field.key] = value
  }
  return settings
}
