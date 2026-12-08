import { shellQuote, type SourceOwnerSetRequest } from '@canonry/canonry-contracts'
import { createApiClient } from '../client.js'
import { isMachineFormat } from '../cli-error.js'
import { printJson } from '../cli-output.js'

function ownerLabel(owner: string, competitorDomain: string | null): string {
  return owner === 'competitor' ? `competitor ${competitorDomain ?? ''}`.trim() : owner
}

/** Who owns which cited page, channel or community for a project. */
export async function listSourceOwners(project: string, opts: { format?: string }): Promise<void> {
  const data = await createApiClient().listSourceOwners(project)
  if (isMachineFormat(opts.format)) {
    printJson(data)
    return
  }
  if (data.owners.length === 0) {
    console.log(`No source owners for "${project}". Add one with: canonry source-owners set ${shellQuote(project)} youtube.com/@handle --owner own`)
    return
  }
  console.log(`Source owners for "${project}" (${data.total})`)
  const width = Math.max(...data.owners.map(entry => entry.pattern.length))
  for (const entry of data.owners) {
    console.log(`  ${entry.pattern.padEnd(width)}  ${ownerLabel(entry.owner, entry.competitorDomain)}${entry.stale ? '  (stale)' : ''}`)
  }
  const stale = data.owners.find(entry => entry.stale)
  if (stale) {
    console.log(`  A stale entry names a competitor this project no longer tracks. It decides nothing until the competitor is tracked again. Remove one with: canonry source-owners remove ${shellQuote(project)} ${shellQuote(stale.pattern)}`)
  }
}

export async function setSourceOwner(project: string, request: SourceOwnerSetRequest, opts: { format?: string }): Promise<void> {
  const saved = await createApiClient().setSourceOwner(project, {
    pattern: request.pattern,
    owner: request.owner,
    ...(request.competitor !== undefined ? { competitor: request.competitor } : {}),
  })
  if (isMachineFormat(opts.format)) {
    printJson(saved)
    return
  }
  console.log(`${saved.pattern} is now ${ownerLabel(saved.owner, saved.competitorDomain)}. See what it covers with: canonry citations social ${shellQuote(project)}`)
}

export async function removeSourceOwner(project: string, pattern: string, opts: { format?: string }): Promise<void> {
  await createApiClient().removeSourceOwner(project, pattern)
  if (isMachineFormat(opts.format)) {
    printJson({ pattern, removed: true })
    return
  }
  console.log(`Removed the source owner for ${pattern}.`)
}
