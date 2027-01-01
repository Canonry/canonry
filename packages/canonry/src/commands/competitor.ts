import fs from 'node:fs'
import {
  competitorAppendRequestSchema,
  formatPercent,
  CompetitorChangeKinds,
  CompetitorShareImpactCaveats,
  normalizeCompetitorAliases,
  normalizeCompetitorDomain,
  RatioUnits,
  shareOfVoiceLabel,
  shareOfVoiceReason,
  type CompetitorAutoAlias,
  type CompetitorAutoAliasCandidate,
  type CompetitorAutoAliasDetectionDto,
  type CompetitorDto,
  type ShareOfVoiceContext,
} from '@canonry/canonry-contracts'
import { createApiClient } from '../client.js'
import { CliError, isMachineFormat, usageError } from '../cli-error.js'
import { readInputText } from '../cli-input.js'
import { emitJsonl, printJson, printJsonLine } from '../cli-output.js'
import type { CompetitorChangePreviewResponse, CompetitorShareImpact, CompetitorLandscapeQuery, CompetitorLandscapeResponse, CompetitorSuggestionsQuery, CompetitorSuggestionsResponse, ModelEvidenceState } from '@canonry/canonry-contracts'

function getClient() {
  return createApiClient()
}

function printCompetitorPreviewImpact(impact: CompetitorShareImpact, preview?: CompetitorChangePreviewResponse): void {
  const before = impact.before
  const after = impact.after
  const beforeBasis = before.basis === 'tracked' ? 'tracked competitor' : 'observed competitor'
  const afterBasis = after.basis === 'tracked' ? 'tracked competitor' : 'observed competitor'
  const frame = impact.runIds.length > 0
    ? `latest stored sweep, ${impact.runIds.length} run${impact.runIds.length === 1 ? '' : 's'}`
    : shareOfVoiceReason(before.reason ?? null) || 'no latest stored sweep'
  const classLabel = impact.queryClass === 'pooled' ? 'pooled queries' : `${impact.queryClass} queries`
  console.log(`Mention share ${formatPercent(before.percent, RatioUnits.percent)} -> ${formatPercent(after.percent, RatioUnits.percent)} (${frame}, ${classLabel}): project mentions ${before.projectMentions}, ${beforeBasis} mentions ${before.competitorMentions} -> ${afterBasis} mentions ${after.competitorMentions}; ${beforeBasis} competitors ${before.competitorCount} -> ${afterBasis} competitors ${after.competitorCount}. Restates every stored period.`)
  if (preview) {
    console.log('Dry run: no changes written.')
    const plan = preview.plan
    const planParts = [
      ...(plan.added.length > 0 ? [`add ${plan.added.join(', ')}`] : []),
      ...(plan.removed.length > 0 ? [`remove ${plan.removed.join(', ')}`] : []),
      ...(plan.aliasChanges.length > 0 ? [`change aliases for ${plan.aliasChanges.map(change => change.domain).join(', ')}`] : []),
      ...(plan.droppedAliases.length > 0 ? [`reject ${plan.droppedAliases.length} aliases`] : []),
    ]
    console.log(`Plan: ${planParts.length > 0 ? planParts.join('; ') : 'no stored changes'}.`)
    if (preview.change === CompetitorChangeKinds.add) {
      const requirement = preview.bulkAdd.acknowledgementRequired
        ? 'requires --acknowledge-bulk-add for the real write'
        : 'does not require bulk acknowledgement'
      console.log(`Bulk add: ${plan.added.length} requested; ${preview.bulkAdd.count} additions in the trailing 24 hours, with a limit of ${preview.bulkAdd.limit}; ${requirement}.`)
    }
  }
  for (const caveat of impact.caveats) {
    if (caveat === CompetitorShareImpactCaveats['basis-changed']) console.log(`Caveat: the competitor basis changed from ${beforeBasis} to ${afterBasis}.`)
    if (caveat === CompetitorShareImpactCaveats['auto-alias-rescan-pending']) console.log('Caveat: answer-derived aliases are pending a rescan.')
    if (caveat === CompetitorShareImpactCaveats['pooled']) console.log('Caveat: branded and non-brand queries are pooled because no usable project brand was configured.')
  }
}

export interface CompetitorCompletionOptions {
  wait?: boolean
  waitTimeout?: string
  acknowledgeBulkAdd?: boolean
}

function completionTimeout(options: CompetitorCompletionOptions, dryRun = false): number | undefined {
  const raw = options.waitTimeout
  if (raw !== undefined && (!/^[1-9]\d*$/.test(raw) || !Number.isSafeInteger(Number(raw)))) {
    throw usageError('--wait-timeout must be a positive integer number of seconds')
  }
  if (raw !== undefined && !options.wait) throw usageError('--wait-timeout requires --wait')
  if (options.wait && dryRun) throw usageError('--wait cannot be combined with --dry-run')
  return options.wait ? Number(raw ?? '120') * 1_000 : undefined
}

/** Wait only for the persisted answer-field pass; alias detection has its own lifecycle. */
async function waitForCompetitorFields(client: ReturnType<typeof getClient>, project: string, timeout: number | undefined): Promise<void> {
  if (timeout === undefined) return
  const deadline = Date.now() + timeout
  for (;;) {
    const state = await client.getProject(project)
    if (state.answerFieldsRecompute === null) return
    if (state.answerFieldsRecompute === undefined) {
      throw new CliError({
        code: 'WAIT_STATUS_UNAVAILABLE',
        message: 'The write committed, but this server does not expose answer-field recomputation status. Upgrade the server to use --wait.',
        details: { project, writeCommitted: true },
        exitCode: 2,
      })
    }
    const remaining = deadline - Date.now()
    if (remaining <= 0) {
      throw new CliError({
        code: 'OPERATION_IN_PROGRESS',
        message: 'The write committed; stored answer fields are still being recomputed. Read the project status to check completion.',
        details: { project, writeCommitted: true, answerFieldsRecompute: state.answerFieldsRecompute },
        exitCode: 2,
      })
    }
    await new Promise(resolve => setTimeout(resolve, Math.min(500, remaining)))
  }
}

export async function replaceCompetitors(project: string, competitors: string[], acknowledgeBulkAdd?: boolean, format?: string): Promise<void> {
  const rows = await createApiClient().replaceCompetitors(project, { competitors, acknowledgeBulkAdd })
  if (format === 'jsonl') return emitJsonl(rows)
  if (isMachineFormat(format)) return printJson(rows)
  console.log(`Tracking ${rows.length} competitors for ${project}.`)
}

export async function removeCompetitorById(project: string, id: string, format?: string): Promise<void> {
  await createApiClient().deleteCompetitorById(project, id)
  if (isMachineFormat(format)) return printJson({ ok: true })
  console.log(`Removed competitor ${id} from ${project}.`)
}

/** Import curated competitors in a single append, retaining aliases per entry. */
export async function importCompetitors(project: string, filePath: string, format?: string, completion: CompetitorCompletionOptions = {}): Promise<void> {
  const timeout = completionTimeout(completion)
  if (!fs.existsSync(filePath)) {
    throw new CliError({ code: 'COMPETITOR_IMPORT_FILE_NOT_FOUND', message: `File not found: ${filePath}`, details: { filePath } })
  }
  const content = readInputText(filePath, `The competitor import file ${filePath}`)
  let entries: unknown
  if (filePath.toLowerCase().endsWith('.json')) {
    try { entries = JSON.parse(content) } catch {
      throw new CliError({ code: 'VALIDATION_ERROR', message: 'Competitor import must contain a JSON array of domains or { domain, aliases } entries', details: { filePath } })
    }
  } else {
    entries = content.split(/\r?\n/).map(line => line.trim()).filter(line => line && !line.startsWith('#')).map(line => {
      const [domain, ...aliases] = line.split(',').map(value => value.trim())
      return aliases.length ? { domain, aliases } : domain
    })
  }
  const parsed = competitorAppendRequestSchema.shape.competitors.safeParse(entries)
  if (!parsed.success) {
    throw new CliError({ code: 'VALIDATION_ERROR', message: 'Invalid competitor import entries', details: { filePath, issues: parsed.error.issues } })
  }
  const client = getClient()
  const existing = new Set((await client.listCompetitors(project)).map(row => normalizeCompetitorDomain(row.domain)))
  const requested = new Set(parsed.data.map(entry => normalizeCompetitorDomain(typeof entry === 'string' ? entry : entry.domain)))
  const current = completion.acknowledgeBulkAdd
    ? await client.appendCompetitors(project, parsed.data, { acknowledgeBulkAdd: true })
    : await client.appendCompetitors(project, parsed.data)
  await waitForCompetitorFields(client, project, timeout)
  const domains = current.map(row => row.domain)
  const addedDomains = domains.filter(domain => {
    const normalized = normalizeCompetitorDomain(domain)
    return requested.has(normalized) && !existing.has(normalized)
  })
  const result = { project, domains, addedDomains, addedCount: addedDomains.length }
  if (format === 'jsonl') emitJsonl([result])
  else if (format === 'json') printJson(result)
  else console.log(`Imported ${addedDomains.length} new competitor(s) to "${project}".`)
}

/**
 * `canonry competitor add`. With `aliases` (one domain only), the names are
 * added to that competitor's curated alias list, tracked already or not.
 */
export async function addCompetitors(project: string, domains: string[], format?: string, aliases: string[] = [], dryRun = false, completion: CompetitorCompletionOptions = {}): Promise<void> {
  const timeout = completionTimeout(completion, dryRun)
  const client = getClient()
  if (dryRun) {
    const preview = await client.previewCompetitorChange(project, { change: CompetitorChangeKinds.add, competitors: aliases.length ? [{ domain: domains[0]!, aliases }] : domains })
    if (isMachineFormat(format)) printJson({ dryRun: true, ...preview })
    else printCompetitorPreviewImpact(preview.impact, preview)
    return
  }
  const existing = await client.listCompetitors(project)
  const existingDomains = existing.map(c => c.domain)
  const existingSet = new Set(existingDomains)
  // Compare in the stored (registrable) form, so `www.rival.example` counts as
  // the `rival.example` row it creates.
  const requested = new Set(uniqueStrings(domains).map(domain => normalizeCompetitorDomain(domain.trim())))
  const entries = aliases.length > 0 ? domains.map(domain => ({ domain, aliases })) : domains
  const current = completion.acknowledgeBulkAdd
    ? await client.appendCompetitors(project, entries, { acknowledgeBulkAdd: true })
    : await client.appendCompetitors(project, entries)
  await waitForCompetitorFields(client, project, timeout)
  const currentDomains = current.map(c => c.domain)
  const addedDomains = currentDomains.filter(domain => requested.has(domain) && !existingSet.has(domain))
  const aliasTarget = aliases.length > 0 ? normalizeCompetitorDomain(domains[0]!.trim()) : null
  // Compared in stored form: a row an older build stored as a subdomain is
  // the competitor the aliases were added to.
  const aliasRow = aliasTarget ? current.find(c => normalizeCompetitorDomain(c.domain) === aliasTarget) : undefined

  if (isMachineFormat(format)) {
    printJson({
      project,
      domains: currentDomains,
      addedDomains,
      addedCount: addedDomains.length,
      // The aliased competitor as the API returns it (`CompetitorDto`).
      ...(aliasRow ? { competitor: aliasRow } : {}),
    })
    return
  }

  if (addedDomains.length === 0) {
    console.log(`No new competitors added to "${project}" (all already tracked).`)
  } else {
    console.log(`Added ${addedDomains.length} competitor(s) to "${project}".`)
  }
  if (aliasRow) console.log(`Aliases for ${aliasRow.domain}: ${formatAliases(storedAliases(aliasRow))}`)
}

/**
 * A newer CLI can be pointed at an older server that predates the field; its
 * competitors have no aliases. JSON output stays the server's response.
 */
function storedAliases(competitor: CompetitorDto): string[] {
  return (competitor as { aliases?: string[] }).aliases ?? []
}

function formatAliases(aliases: readonly string[]): string {
  return aliases.length > 0 ? aliases.join(', ') : '(none)'
}

function sameAliasName(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase()
}

export interface CompetitorAliasesOptions extends CompetitorCompletionOptions {
  /** Replace the list exactly. */
  set?: string[]
  /** Append names. */
  add?: string[]
  /** Remove names (case-insensitive). */
  remove?: string[]
  /** Remove every alias. */
  clear?: boolean
  /** Block names from answer-derived auto-detection. */
  block?: string[]
  /** Release blocked names back to auto-detection. */
  unblock?: string[]
  /** Preview the resulting alias identity and share impact without writing. */
  dryRun?: boolean
  format?: string
}

/**
 * `canonry competitor aliases`. With no change flag it reads the competitor's
 * aliases. `--set` / `--clear` write the exact list. `--add` alone appends
 * server-side in one call (`POST /competitors` with `{ domain, aliases }`), so
 * concurrent adds never overwrite each other. `--remove` reads the list, edits
 * it and writes it back through the exact-set route, so an edit made by
 * another client between that read and write is overwritten. Every write is
 * idempotent (an unchanged list writes nothing server-side).
 */
export async function competitorAliases(project: string, domain: string, options: CompetitorAliasesOptions): Promise<void> {
  const timeout = completionTimeout(options, options.dryRun)
  if (options.wait && !options.set && !options.clear && !options.add && !options.remove && !options.block && !options.unblock) {
    throw usageError('--wait requires an alias change')
  }
  const client = getClient()
  if (options.dryRun && (options.block !== undefined || options.unblock !== undefined)) {
    throw new CliError({
      code: 'VALIDATION_ERROR',
      message: '--dry-run previews curated alias changes only; block and unblock are answer-derived detection controls',
      displayMessage: 'Error: --dry-run cannot preview --block or --unblock. Use competitor aliases detect for a read-only detection preview.',
      details: { project, domain },
    })
  }
  let result: CompetitorDto
  if (options.dryRun) {
    const target = normalizeCompetitorDomain(domain.trim())
    const matches = (await client.listCompetitors(project)).filter(c => normalizeCompetitorDomain(c.domain) === target)
    const current = matches.at(0)
    if (!current) {
      throw new CliError({
        code: 'NOT_FOUND',
        message: `Competitor "${target}" is not tracked by project "${project}"`,
        displayMessage: `Error: competitor "${target}" is not a project competitor of "${project}".`,
        details: { project, domain: target },
      })
    }
    const currentAliases = storedAliases(current)
    const nextAliases = options.set !== undefined || options.clear === true
      ? (options.clear ? [] : options.set ?? [])
      : [
          ...currentAliases.filter(alias => !((options.remove ?? []).some(name => sameAliasName(name, alias)))),
          ...(options.add ?? []),
        ]
    const preview = await client.previewCompetitorChange(project, {
      change: CompetitorChangeKinds.aliases,
      domain: current.domain,
      aliases: nextAliases,
      mode: 'set',
    })
    if (isMachineFormat(options.format)) printJson({ dryRun: true, ...preview })
    else printCompetitorPreviewImpact(preview.impact, preview)
    return
  }
  if (options.block !== undefined) {
    result = await client.blockCompetitorAliases(project, domain, options.block)
  } else if (options.unblock !== undefined) {
    result = await client.unblockCompetitorAliases(project, domain, options.unblock)
  } else if (options.set !== undefined || options.clear === true) {
    result = await client.setCompetitorAliases(project, domain, options.clear ? [] : options.set ?? [])
  } else {
    const target = normalizeCompetitorDomain(domain.trim())
    // Any spelling finds the stored row, including one an older build stored
    // as a subdomain; several rows for one competitor are refused, as the API
    // refuses them, rather than editing one at random.
    const matches = (await client.listCompetitors(project)).filter(c => normalizeCompetitorDomain(c.domain) === target)
    if (matches.length > 1) {
      // The removal discards the rows' curated aliases, so the hint restates
      // them on the add that follows.
      const rows = [...matches].sort((a, b) => a.domain.localeCompare(b.domain))
      const aliases = normalizeCompetitorAliases(rows.flatMap(storedAliases))
      const addAgain = `canonry competitor add ${project} ${target}${aliases.map(alias => ` --alias ${JSON.stringify(alias)}`).join('')}`
      const stored = `${matches.length} rows (${rows.map(c => c.domain).join(', ')})`
      throw new CliError({
        code: 'VALIDATION_ERROR',
        message: `Competitor ${target} is stored as ${stored}; remove the competitor (every row goes) and add it again: ${addAgain}`,
        displayMessage: `Error: competitor ${target} is stored as ${stored}. Remove it with: canonry competitor remove ${project} ${target}, then add it again with: ${addAgain}`,
        details: { project, domain: target, matches: rows.map(c => ({ id: c.id, domain: c.domain })), aliases },
      })
    }
    const current = matches.at(0)
    if (!current) {
      // It may be a competitor an Advanced market pins without tracking it
      // project-wide: its names are listed by detect and changed by
      // block/unblock (plan names in a draft). Adding it as a project
      // competitor would drop its market boundary, so that comes last.
      throw new CliError({
        code: 'NOT_FOUND',
        message: `Competitor "${target}" is not tracked by project "${project}"`,
        displayMessage: [
          `Error: competitor "${target}" is not a project competitor of "${project}".`,
          `If an Advanced market pins it, list its plan names and learned names with: canonry competitor aliases detect ${project}`,
          `and block or unblock a learned name with: canonry competitor aliases ${project} ${target} --block <name> (or --unblock <name>); change its plan names in a measurement draft.`,
          `To track it in every market instead (it then counts outside its markets): canonry competitor add ${project} ${target}`,
        ].join('\n'),
        details: { project, domain: target },
      })
    }
    const removed = options.remove ?? []
    const added = options.add ?? []
    if (added.length === 0 && removed.length === 0) {
      result = current
    } else if (removed.length === 0) {
      const listed = await client.appendCompetitors(project, [{ domain: current.domain, aliases: added }])
      result = listed.find(c => c.domain === current.domain) ?? current
    } else {
      const next = [
        ...storedAliases(current).filter(alias => !removed.some(name => sameAliasName(name, alias))),
        ...added,
      ]
      result = await client.setCompetitorAliases(project, current.domain, next)
    }
  }

  await waitForCompetitorFields(client, project, timeout)
  if (isMachineFormat(options.format)) {
    printJson(result)
    return
  }
  printCompetitorNames(result)
}

function day(iso: string): string {
  return iso.slice(0, 10)
}

function autoAliasEvidence(
  record: Pick<CompetitorAutoAlias, 'directPairs' | 'runs' | 'namingAnswers' | 'cooccurrences' | 'firstSeen' | 'lastSeen'>
    & { precision: number | null; lift?: number | null; nameCasedAnswers?: number },
): string {
  const precision = record.precision === null ? 'n/a' : formatPercent(record.precision, RatioUnits.fraction)
  const lift = record.lift === undefined || record.lift === null ? '' : ` (${record.lift}x the rate in answers that do not name it)`
  const cased = record.nameCasedAnswers === undefined ? '' : `; written as a name in ${record.nameCasedAnswers}`
  const seen = record.firstSeen ? `; seen ${day(record.firstSeen)} to ${day(record.lastSeen)}` : ''
  return `paired in ${record.directPairs} answers over ${record.runs} sweeps; ${precision} of ${record.namingAnswers} answers naming it cite the site${lift}${cased}; co-occurs in ${record.cooccurrences}${seen}`
}

/** Curated, auto-detected (with evidence) and blocked names of one competitor. */
function printCompetitorNames(competitor: CompetitorDto): void {
  const auto = competitor.autoAliases ?? []
  const blocked = competitor.blockedAliases ?? []
  if (competitor.marketKeys) {
    // Pinned only by Advanced markets: its curated names are its plan names.
    console.log(`Plan names for ${competitor.domain} (Advanced markets: ${competitor.marketKeys.join(', ')}): ${formatAliases(storedAliases(competitor))}`)
  } else {
    console.log(`Aliases for ${competitor.domain}: ${formatAliases(storedAliases(competitor))}`)
  }
  if (auto.length === 0) {
    console.log('Auto-detected from stored answers: (none)')
  } else {
    console.log('Auto-detected from stored answers:')
    for (const record of auto) console.log(`  ${record.name}  (${autoAliasEvidence(record)})`)
  }
  console.log(`Blocked from auto-detection: ${formatAliases(blocked)}`)
}

export interface CompetitorAutoAliasDetectOptions {
  /** Store the result now instead of a dry run. */
  apply?: boolean
  /** Keep the explicit no-write form clear when paired with --apply. */
  dryRun?: boolean
  format?: string
}

const CANDIDATE_MARKS: Record<CompetitorAutoAliasCandidate['status'], string> = {
  added: '+',
  kept: '=',
  removed: '-',
  review: '?',
  rejected: 'x',
}

/**
 * `canonry competitor aliases detect`: answer-derived alias detection across
 * every tracked competitor, from stored answers only. A dry run by default;
 * `--apply` stores the result now, in every `competitorAutoAliases` mode (after
 * each sweep the server stores only for a project in `apply` mode).
 */
export async function detectCompetitorAutoAliases(project: string, options: CompetitorAutoAliasDetectOptions): Promise<void> {
  const client = getClient()
  if (options.dryRun && options.apply) {
    throw new CliError({
      code: 'VALIDATION_ERROR',
      message: '--dry-run and --apply cannot be combined',
      displayMessage: 'Error: --dry-run and --apply cannot be combined.',
      details: { project },
    })
  }
  const result: CompetitorAutoAliasDetectionDto = options.apply
    ? await client.applyCompetitorAutoAliases(project)
    : await client.previewCompetitorAutoAliases(project)

  if (options.format === 'json') {
    printJson(result)
    return
  }
  if (options.format === 'jsonl') {
    // One competitor per line, each carrying the project and whether the
    // pass was stored, so a line lifted out of context is still complete.
    emitJsonl(result.competitors.map(competitor => ({ project: result.project, applied: result.applied, ...competitor })))
    return
  }

  const { scan, thresholds } = result
  console.log(`Competitor auto-alias detection for "${result.project}" (${result.applied ? 'applied' : 'dry run, nothing stored'})`)
  console.log(`Scanned ${scan.runs} runs, ${scan.snapshots} snapshots, ${scan.answers} answers (newest ${scan.maxRuns} runs, up to ${scan.maxSnapshots} snapshots; provider citations ${scan.providerCitations ? 'read' : 'unavailable, answer-text pairings only'})`)
  console.log(`Applies a name paired with the site in ${thresholds.minDirectPairs}+ answers over ${thresholds.minRuns}+ sweeps, named in ${thresholds.minNamingAnswers}+ answers, precision ${formatPercent(thresholds.minPrecision, RatioUnits.fraction)}+, cited ${thresholds.minLift}x+ more often when named than otherwise, written as a name in ${formatPercent(thresholds.minNameCasedShare, RatioUnits.fraction)}+ of them, ${thresholds.dominanceMultiple}x any other competitor's pairings, ${thresholds.minKeyLength}+ letters or digits, and visibly tied to the domain`)
  console.log('Legend: + added  = kept  - removed  ? review only  x rejected')
  if (result.impact) printCompetitorPreviewImpact(result.impact)
  if (result.competitors.length === 0) {
    console.log(`\nNo competitors tracked for "${result.project}".`)
    return
  }
  for (const competitor of result.competitors) {
    // A market competitor: learned from, and stored for, those markets only.
    console.log(competitor.marketKeys ? `\n${competitor.domain}  (Advanced markets: ${competitor.marketKeys.join(', ')})` : `\n${competitor.domain}`)
    if (competitor.aliases.length) console.log(`  ${competitor.marketKeys ? 'plan names' : 'curated'}: ${competitor.aliases.join(', ')}`)
    if (competitor.blockedAliases.length) console.log(`  blocked: ${competitor.blockedAliases.join(', ')}`)
    if (competitor.candidates.length === 0) {
      console.log('  (no candidate names paired with this site)')
      continue
    }
    for (const candidate of competitor.candidates) {
      const reason = candidate.reason ? ` [${candidate.reason}${candidate.conflictsWith ? `: ${candidate.conflictsWith}` : ''}]` : ''
      console.log(`  ${CANDIDATE_MARKS[candidate.status]} ${candidate.name}${reason}  (${autoAliasEvidence(candidate)})`)
    }
  }
  if (!result.applied && result.changed) {
    console.log(`\nRun with --apply to store these changes now (the server also applies them after the next sweep).`)
  }
}

export async function removeCompetitors(project: string, domains: string[], format?: string, dryRun = false): Promise<void> {
  const client = getClient()
  if (dryRun) {
    const preview = await client.previewCompetitorChange(project, { change: CompetitorChangeKinds.remove, competitors: domains })
    if (isMachineFormat(format)) printJson({ dryRun: true, ...preview })
    else printCompetitorPreviewImpact(preview.impact, preview)
    return
  }
  const existing = await client.listCompetitors(project)
  const existingDomains = existing.map(c => c.domain)
  // The server removes every stored row that is a requested competitor in any
  // spelling (`www.`, a subdomain, or a row stored as a subdomain).
  const requested = new Set(uniqueStrings(domains).map(domain => normalizeCompetitorDomain(domain.trim())))
  const current = await client.deleteCompetitors(project, domains)
  const currentSet = new Set(current.map(c => c.domain))
  const removedDomains = existingDomains.filter(domain => requested.has(normalizeCompetitorDomain(domain)) && !currentSet.has(domain))

  if (isMachineFormat(format)) {
    printJson({
      project,
      domains: current.map(c => c.domain),
      removedDomains,
      removedCount: removedDomains.length,
    })
    return
  }

  console.log(`Removed ${removedDomains.length} competitor(s) from "${project}".`)
}

function uniqueStrings(values: readonly string[]): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const value of values) {
    if (seen.has(value)) continue
    seen.add(value)
    result.push(value)
  }
  return result
}

export async function listCompetitors(project: string, format?: string): Promise<void> {
  const client = getClient()
  const comps = await client.listCompetitors(project)

  if (format === 'json') {
    printJson(comps)
    return
  } else if (format === 'jsonl') {
    // One self-contained competitor per line. Each carries `project` so a line
    // lifted out of context still says which project it belongs to; the record's
    // own fields spread last and win.
    emitJsonl(comps.map(c => ({ project, ...c })))
    return
  }

  if (comps.length === 0) {
    console.log(`No competitors found for "${project}".`)
    return
  }

  console.log(`Competitors for "${project}" (${comps.length}):\n`)
  for (const c of comps) {
    const aliases = storedAliases(c)
    const auto = (c.autoAliases ?? []).map(record => record.name)
    const names = [
      ...(aliases.length > 0 ? [`aliases: ${aliases.join(', ')}`] : []),
      ...(auto.length > 0 ? [`auto: ${auto.join(', ')}`] : []),
    ]
    console.log(names.length > 0 ? `  ${c.domain}  (${names.join('; ')})` : `  ${c.domain}`)
  }
}

export interface CompetitorLandscapeOptions extends CompetitorLandscapeQuery {
  format?: string
}

/** `canonry competitor landscape` — stored historical evidence; never starts a provider run. */
export async function showCompetitorLandscape(project: string, options: CompetitorLandscapeOptions): Promise<void> {
  const client = getClient()
  const data = await client.getCompetitorLandscape(project, {
    window: options.window,
    scope: options.scope,
    groupKey: options.groupKey,
    provider: options.provider,
    ...(options.groupBy ? { groupBy: options.groupBy } : {}),
    ...(options.model !== undefined ? { model: options.model } : {}),
    queryClass: options.queryClass,
    location: options.location,
    runId: options.runId,
    answers: options.answers,
    namedInstead: options.namedInstead,
  })

  if (options.format === 'json') {
    printJson(data)
    return
  }
  // The response has several dependent row collections plus evidence metadata;
  // JSONL therefore emits one compact, self-contained document on one line.
  if (options.format === 'jsonl') {
    printJsonLine(data)
    return
  }
  printCompetitorLandscape(data)
}

export interface CompetitorSuggestionsOptions extends CompetitorSuggestionsQuery {
  format?: string
}

/** `canonry competitor suggest`: rank stored, answer-grounded competitor candidates. */
export async function suggestCompetitors(project: string, options: CompetitorSuggestionsOptions = {}): Promise<void> {
  const client = getClient()
  const data = await client.suggestCompetitors(project, {
    window: options.window,
    minAnswers: options.minAnswers,
    queryClass: options.queryClass,
    groupKey: options.groupKey,
    limit: options.limit,
  })

  if (options.format === 'json') {
    printJson(data)
    return
  }
  if (options.format === 'jsonl') {
    emitJsonl(data.candidates.map(candidate => ({
      project: data.project,
      window: data.window,
      filters: data.filters,
      ...candidate,
    })))
    return
  }
  printCompetitorSuggestions(data)
}

function printCompetitorSuggestions(data: CompetitorSuggestionsResponse): void {
  console.log(`Competitor suggestions for "${data.project}" (${data.window})`)
  const population = data.filters.queryClass === 'all' ? 'pooled (all)' : data.filters.queryClass
  console.log(`Counting ${population} queries, requiring ${data.thresholds.minAnswers} answer(s).`)
  if (data.candidates.length === 0) {
    console.log('No stored candidates met the threshold.')
  } else {
    for (const candidate of data.candidates) {
      const names = candidate.names.length > 0 ? `; names: ${candidate.names.map(name => `${name.name} (${name.answerCount})`).join(', ')}` : ''
      console.log(`  ${candidate.domain}  ${candidate.status}, named in ${candidate.namingAnswers} answer(s), cited in ${candidate.citingAnswers}, both in ${candidate.bothAnswers}, paired in ${candidate.pairedAnswers}${candidate.reason ? `; reason: ${candidate.reason}` : ''}${names}`)
    }
  }
  console.log(`Evidence: ${data.evidence.answeredResults} answer(s), ${data.evidence.sourceResults} source result(s), ${data.runCount} sweep(s).`)
}

function printCompetitorLandscape(data: CompetitorLandscapeResponse): void {
  const scope = data.scope.kind === 'group'
    ? `market ${data.scope.groupKey}`
    : data.scope.kind === 'all-markets' ? 'all markets' : 'project'
  console.log(`Competitor landscape · ${scope} · ${data.window}`)
  if (data.filters.model !== undefined) {
    console.log(`Requested model filter: ${data.filters.provider} · ${data.filters.model}`)
  }
  console.log('Mention share is answer-text evidence; citations are independent source-list evidence.')
  console.log(
    data.filters.queryClass === 'all'
      ? 'Share of voice is blank: branded and non-brand queries are pooled here. Add --query-class non-brand for a ratio.'
      : `Counting ${data.filters.queryClass} queries only.`,
  )
  if (data.reason) console.log(shareOfVoiceReason(data.reason))
  const changedAt = [data.competitorSetChangedAt, data.competitorIdentityChangedAt]
    .filter((value): value is string => value !== null && value !== undefined)
    .sort()
    .at(-1)
  if (changedAt && data.competitorListRestated === true) {
    console.log(`Competitor list changed ${changedAt}: earlier periods were restated`)
  }
  if (data.truncated) console.log('Top 100 observed competitors and top 100 other cited sources shown; pinned competitors are complete.')
  console.log('')
  printLandscapeRows('Your brand', [data.project], false, data, data.filters.queryClass)
  printLandscapeRows('Pinned competitors', data.pinned, false, data, data.filters.queryClass)
  printLandscapeRows('Observed competitors', data.observed, false, data, data.filters.queryClass)
  printLandscapeRows('Other cited sources', data.otherSources, false, data, data.filters.queryClass)
  console.log('')
  console.log(
    `Evidence: ${data.evidence.answeredResults} answer-text result(s), ${data.evidence.sourceResults} source result(s); `
    + `excluded: ${data.evidence.excludedProbeResults} probe, ${data.evidence.excludedNonCompletedResults} non-completed.`,
  )
  if (data.observedNames?.length) {
    const total = data.observedNamesTotal ?? data.observedNames.length
    console.log(total > data.observedNames.length
      ? `Names observed in answers (not a comparison set), top ${data.observedNames.length} of ${total}:`
      : 'Names observed in answers (not a comparison set):')
    for (const row of data.observedNames) console.log(`  ${row.name} · ${row.answerCount} answers`)
  }
  if (data.namedInstead) {
    console.log(`Queries that named ${data.namedInstead.domain} and not you: ${data.namedInstead.queries.length || 'none'}`)
    for (const row of data.namedInstead.queries) console.log(`  ${row.query} · ${row.providers.join(', ')}`)
  }
  if (data.modelComparison) printModelComparison(data.modelComparison, data.filters.queryClass)
}

function describeServedModels(evidence: ModelEvidenceState): string {
  if (evidence.status === 'unknown') return 'Unknown (not disclosed)'
  if (evidence.status === 'known') return evidence.model
  return [...evidence.models, ...(evidence.includesUnknown ? ['Unknown (not disclosed)'] : [])].join(', ')
}

function printModelComparison(comparison: NonNullable<CompetitorLandscapeResponse['modelComparison']>, queryClass: string): void {
  console.log('')
  console.log(`Model comparison · requested-model basis · ${comparison.groups.length} of ${comparison.totalGroups} groups`)
  console.log('Groups use stored observations. They do not form a matched-query or equal-weight comparison.')
  if (comparison.truncated) console.log('The first 50 provider/model groups are shown. Additional groups are omitted.')
  for (const group of comparison.groups) {
    console.log('')
    console.log(`${group.provider} · requested model: ${group.model ?? 'Unknown (not recorded)'}`)
    console.log(`Served model evidence: ${describeServedModels(group.servedModels)}`)
    console.log(`Samples: ${group.snapshotCount} snapshot(s), ${group.evidence.answeredResults} answer-text result(s), ${group.evidence.sourceResults} source result(s).`)
    if (group.reason) console.log(shareOfVoiceReason(group.reason))
    printLandscapeRows('Your brand', [group.project], true, group, queryClass)
    printLandscapeRows('Pinned competitors', group.pinned, true, group, queryClass)
    printLandscapeRows('Observed competitors', group.observed, true, group, queryClass)
    printLandscapeRows('Other cited sources', group.otherSources, true, group, queryClass)
    if (group.truncated) console.log('Top 100 observed competitors and top 100 other sources shown. Pinned competitors are complete.')
  }
}

function printLandscapeRows(
  heading: string,
  rows: readonly CompetitorLandscapeResponse['pinned'][number][],
  showSampleCount = false,
  context?: Partial<ShareOfVoiceContext>,
  queryClass = 'all',
): void {
  console.log(`${heading}:`)
  if (rows.length === 0) {
    console.log('  —')
    return
  }
  for (const row of rows) {
    const sov = `${shareOfVoiceLabel(row.shareOfVoice, context)} · ${queryClass} queries`
    console.log(`  ${row.domain}  mention ${row.mentionCount} · citation ${row.citationCount} · SOV ${sov}${showSampleCount ? ` · answers ${row.answeredResults}` : ''}`)
  }
}
