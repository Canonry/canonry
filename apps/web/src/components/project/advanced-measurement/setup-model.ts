import type { MeasurementDiscoveryFolder } from '@canonry/canonry-contracts'

/** What the Import step asks for. It stays as typed when an import fails. */
export interface SetupImportDraft {
  sitemapUrl: string
  /** The ticked folders of the sitemap that was read, by `folderId`. */
  folderIds: readonly string[]
  /** Text in the last part of a page address that leaves the page out. */
  skippedPages: string
  examplePropertyUrl: string
  preferredHost: string
  propertyPathPattern: string
  additionalHost: string
  additionalPathPattern: string
}

export interface SetupSitemap {
  /** The address as it was typed when it was read. Another one has to be read first. */
  url: string
  folders: readonly MeasurementDiscoveryFolder[]
}

export function folderId(folder: MeasurementDiscoveryFolder): string {
  return `${folder.host}${folder.pathTemplate}`
}

/** Pages in these folders. An import can add fewer, because it skips pages the setup already has. */
export function folderPages(folders: readonly MeasurementDiscoveryFolder[]): number {
  return folders.reduce((total, folder) => total + folder.pages, 0)
}

/** A page of the setup, whether or not it is measured as a Property. */
export interface SetupProperty {
  id: string
  name: string
  /** Its pages. The first one stands under its name. */
  urls: readonly string[]
  /** Names that count as a mention, and the longer names that settle a shared one. */
  aliases: readonly string[]
  identityAliases: readonly string[]
  /** `new` pages wait for a choice: they may be a Property that moved. */
  state: 'included' | 'left-out' | 'new'
  groupIds: readonly string[]
  /** Names that another Property uses too, as the last check reported them. */
  sharedNames: readonly { name: string; others: readonly string[] }[]
  /** Properties that a new page may belong to. */
  matches: readonly { id: string; name: string }[]
}

export interface SetupPropertyInput {
  name: string
  aliases: string[]
  identityAliases: string[]
  urls: string[]
}

export interface SetupGroup {
  id: string
  name: string
  propertyIds: readonly string[]
  competitors: readonly string[]
  /** The server keeps a group while another one sits inside it. */
  hasSubgroups: boolean
}

export interface SetupGroupInput {
  /** Omitted for a new group. */
  id?: string
  name: string
  propertyIds: readonly string[]
  /** Domains as typed. Omitted to keep the group's saved competitors. */
  competitorDomains?: string
}

export interface SetupQuery {
  id: string
  /** Null when an assignment still names a query the project no longer tracks. */
  text: string | null
  propertyIds: readonly string[]
}

/** A group is an assignment shortcut. Published assignments still name Properties. */
export type SetupAudience =
  | { kind: 'none' }
  | { kind: 'all' }
  | { kind: 'group'; groupId: string }
  | { kind: 'specific'; propertyIds: readonly string[] }

export interface SetupEngine {
  id: string
  provider: string
  label: string
  model?: string
}

export interface SetupMarket {
  id: string
  label: string
  measurementCount: number
  assignmentIds: readonly string[]
  groupId?: string
}

export interface SetupMarketAssignment {
  id: string
  property: string
  query: string
  context: string
  queryClass: string
  groupIds: readonly string[]
}

export interface SetupMarketInput {
  id?: string
  name: string
  assignmentIds: readonly string[]
}

/** What the server says assigning the ticked queries would add. */
export interface SetupAssignmentImpact {
  addedAssignments: number
  addedProviderCalls: number
  fullRunProviderCalls: number
}

export interface SetupMarketRoutingImpact {
  matchedMeasurements: number
  changedMeasurements: number
  addedProviderCalls: number
  fullRunProviderCalls: number
}

/** A readable identifier for something the operator names here: "group-new-england". */
export function stableKey(value: string, prefix: string): string {
  const normalized = value.trim().toLocaleLowerCase().replace(/[^a-z0-9._~-]+/g, '-').replace(/^-+|-+$/g, '')
  return `${prefix}-${normalized || 'item'}`.slice(0, 128)
}

export function changeSelection(values: readonly string[], value: string, checked: boolean): string[] {
  if (checked) return values.includes(value) ? [...values] : [...values, value]
  return values.filter(item => item !== value)
}

export function queryText(query: SetupQuery): string {
  return query.text?.trim() || 'Unavailable tracked query'
}

/** The Properties an audience covers now, in the setup's own order. */
export function audiencePropertyIds(
  audience: SetupAudience,
  properties: readonly { id: string }[],
  groups: readonly SetupGroup[],
): string[] {
  if (audience.kind === 'none') return []
  const covered = audience.kind === 'all' ? null
    : new Set(audience.kind === 'specific' ? audience.propertyIds : groups.find(group => group.id === audience.groupId)?.propertyIds)
  return properties.filter(property => !covered || covered.has(property.id)).map(property => property.id)
}

/** Names a set of Properties the short way: all of them, the groups that cover it, then the rest one by one. */
export function coverageLabels(
  propertyIds: readonly string[],
  properties: readonly { id: string; name: string }[],
  groups: readonly SetupGroup[],
): string[] {
  const remaining = new Set(audiencePropertyIds({ kind: 'specific', propertyIds }, properties, groups))
  if (remaining.size === 0) return []
  if (remaining.size === properties.length && properties.length > 1) return ['Every Property']
  const measured = audiencePropertyIds({ kind: 'all' }, properties, groups)
  const whole = groups
    .map(group => ({ name: group.name, members: measured.filter(id => group.propertyIds.includes(id)) }))
    .filter(group => group.members.length > 0 && group.members.every(id => remaining.has(id)))
    .sort((left, right) => right.members.length - left.members.length)
  const labels: string[] = []
  for (const group of whole) {
    if (!group.members.some(id => remaining.has(id))) continue
    labels.push(group.name)
    for (const id of group.members) remaining.delete(id)
  }
  return [...labels, ...properties.filter(property => remaining.has(property.id)).map(property => property.name)]
}
