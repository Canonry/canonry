import { type WebflowStatusDto, webflowConnectRequestSchema } from '@canonry/canonry-contracts'
import { type ApiClient, createApiClient } from '../client.js'
import { isMachineFormat, usageError } from '../cli-error.js'
import { printJson } from '../cli-output.js'

export async function printWebflowResponse(read: (client: ApiClient) => Promise<unknown>): Promise<void> {
  printJson(await read(createApiClient()))
}

function printWebflowStatus(status: WebflowStatusDto, format?: string): void {
  if (isMachineFormat(format)) {
    printJson(status)
    return
  }
  if (!status.connected) {
    console.log('Webflow is not connected.')
    return
  }
  console.log(`Webflow site ${status.displayName ?? status.shortName ?? '(unnamed)'} (${status.siteId})`)
  console.log(`Webflow domain ${status.webflowDomain ?? 'unavailable'}`)
  console.log(`Custom domains ${status.customDomains.map(domain => domain.host).join(', ') || 'none'}`)
  console.log(`Public domain ${status.domainSelection.selectedHost ?? status.domainSelection.status}. ${status.domainSelection.reason}`)
  console.log(`Publication ${status.publication.status} (${status.publication.lastPublished ?? 'date unavailable'})`)
  for (const [kind, locales] of [
    ['Primary', status.locales.primary ? [status.locales.primary] : []],
    ['Secondary', status.locales.secondary],
  ] as const) {
    for (const locale of locales) {
      console.log(`${kind} locale ${locale.tag ?? locale.displayName ?? locale.id}, /${locale.subdirectory ?? ''} (site ${locale.id}, CMS ${locale.cmsLocaleId ?? 'unavailable'})`)
    }
  }
  console.log(`Collections ${status.collectionCount}. Mapped collection ${status.mappedCollection ?? 'none'}`)
  console.log(`Last successful read ${status.lastReadAt ?? 'none'}`)
  console.log(`Last successful write ${status.lastWriteAt ?? 'none'}`)
  for (const scope of status.writeScopes) {
    console.log(`${scope.scope} ${scope.status}${scope.lastUsedAt ? ` (${scope.lastUsedAt})` : ''}`)
  }
  for (const read of status.reads) console.log(`Read ${read.resource} ${read.status} (${read.requiredScope})`)
  console.log(`Next available read ${status.nextRead.resource} (${status.nextRead.requiredScope})`)
}

export async function webflowConnect(project: string, siteId: string, token: string, format?: string): Promise<void> {
  const request = webflowConnectRequestSchema.safeParse({ siteId, token })
  if (!request.success) throw usageError('Invalid Webflow site ID or token. Use --site-id with --token-stdin or --token-env <VAR>.')
  printWebflowStatus(await createApiClient().connectWebflow(project, request.data), format)
}

export async function webflowStatus(project: string, format?: string): Promise<void> {
  printWebflowStatus(await createApiClient().getWebflowStatus(project), format)
}

export async function webflowDisconnect(project: string, format?: string): Promise<void> {
  await createApiClient().disconnectWebflow(project)
  if (isMachineFormat(format)) printJson({ project, disconnected: true })
  else console.log(`Webflow disconnected from project "${project}".`)
}
