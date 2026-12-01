import { and, desc, eq, gt, inArray } from 'drizzle-orm'
import {
  CheckCategories,
  CheckScopes,
  CheckStatuses,
  defaultProviderDisplayName,
  formatZonedTimestamp,
  isProviderAccountFailure,
  isProviderAvailable,
  parseRunError,
  PROVIDER_ACCOUNT_FAILURE_STREAK,
  providerConnectionName,
  providerFailureLabel,
  ProviderErrorCodes,
  RunKinds,
  RunStatuses,
  RunTriggers,
  type ProviderErrorCode,
  type RunAdmissionDto,
} from '@canonry/canonry-contracts'
import { auditLog, runs } from '@canonry/canonry-db'
import { providerSettingsChangeCouldFix, runAdmissionState } from '../../run-queue.js'
import type { CheckDefinition, CheckOutput, DoctorContext, ProjectInfo } from '../types.js'

/**
 * Is an AI provider failing on its account (a rejected key, denied access, or
 * an account out of credit) in this project's checks?
 *
 * Run admission leaves a provider out of a project's checks once it failed
 * that way in each of its last `PROVIDER_ACCOUNT_FAILURE_STREAK` runs, and
 * calls it again once a day. The project page shows that hold, but nothing
 * told an operator who did not open the page, and the runs before a hold said
 * nothing at all. This check reads the same admission as the page
 * (`runAdmissionState`), so the two never disagree, and warns from the first
 * account failure in the newest check.
 */

const CHECK_ID = 'providers.account-failures'

interface AccountFailure {
  /** The connection that owns the key: OpenRouter routes share one. */
  provider: string
  code: ProviderErrorCode
}

/** The first provider by name, and how many more: alert words stay one short line. */
function firstAndCount(providers: readonly string[]): string {
  const first = defaultProviderDisplayName(providers[0]!)
  return providers.length > 1 ? `${first} and ${providers.length - 1} more` : first
}

/**
 * The account failures of the project's newest finished check, one per
 * connection, less a provider this host no longer runs and a provider whose
 * key, model or endpoint was saved since (the run admission rule for ending a
 * hold, `providerSettingsChangeCouldFix`).
 */
function newestCheckAccountFailures(ctx: DoctorContext, project: ProjectInfo): { runId: string; failures: AccountFailure[] } | null {
  const newest = ctx.db.select({ id: runs.id, error: runs.error, createdAt: runs.createdAt })
    .from(runs)
    .where(and(
      eq(runs.projectId, project.id),
      eq(runs.kind, RunKinds['answer-visibility']),
      inArray(runs.status, [RunStatuses.completed, RunStatuses.partial, RunStatuses.failed]),
    ))
    // `id` breaks the tie between an all-locations fan-out's siblings.
    .orderBy(desc(runs.createdAt), desc(runs.id))
    .limit(1)
    .get()
  if (!newest) return null
  const families = ctx.providerRouteFamilies ?? undefined
  const runnable = ctx.getRunnableProviderNames?.()
  const byConnection = new Map<string, AccountFailure>()
  for (const [name, entry] of Object.entries(parseRunError(newest.error)?.providers ?? {})) {
    // A skipped provider was not called; the admission read reports its hold.
    if (entry.skipped || !entry.code || !isProviderAccountFailure(entry.code)) continue
    if (runnable && !isProviderAvailable(name, runnable, families)) continue
    const connection = providerConnectionName(name, families)
    if (!byConnection.has(connection)) byConnection.set(connection, { provider: connection, code: entry.code })
  }
  if (byConnection.size === 0) return { runId: newest.id, failures: [] }
  const fixed = new Set(ctx.db.select({ entityId: auditLog.entityId, action: auditLog.action, diff: auditLog.diff })
    .from(auditLog)
    .where(and(
      eq(auditLog.entityType, 'provider'),
      inArray(auditLog.entityId, [...byConnection.keys()]),
      gt(auditLog.createdAt, newest.createdAt),
    ))
    .all()
    .filter(change => providerSettingsChangeCouldFix(change.action, change.diff))
    .map(change => change.entityId))
  return { runId: newest.id, failures: [...byConnection.values()].filter(failure => !fixed.has(failure.provider)) }
}

const REMEDIATION = "Fix it in the provider's console (a new key, restored access, or more credit). Then save the key with "
  + '`canonry settings provider <name> --api-key <key>` and confirm it with `canonry settings provider test <name>`. '
  + 'Saving a new key, model or endpoint ends a hold at once; added credit is picked up when Canonry calls the provider again.'

/** The next step for the first failing provider, in alert words. */
function nextStep(failure: AccountFailure): string {
  return failure.code === ProviderErrorCodes.PROVIDER_BILLING
    ? `Add credit in ${defaultProviderDisplayName(failure.provider)}'s console.`
    : `Save a working key with \`canonry settings provider ${failure.provider} --api-key <key>\`.`
}

function gradeProviderAccounts(ctx: DoctorContext, project: ProjectInfo): CheckOutput {
  const admission = runAdmissionState(ctx.db, {
    projectId: project.id,
    now: new Date().toISOString(),
    runnableProviders: ctx.getRunnableProviderNames?.(),
    routeFamilies: ctx.providerRouteFamilies,
    selection: RunTriggers.scheduled,
  })
  const newest = newestCheckAccountFailures(ctx, project)
  // Admission lists each model route a sweep would skip; the operator fixes
  // the connection that owns the key, so name each connection once. Routes of
  // one connection share its streak.
  const heldConnections = new Map<string, RunAdmissionDto['providers'][string]>()
  for (const [provider, streak] of Object.entries(admission.providers)) {
    const connection = providerConnectionName(provider, ctx.providerRouteFamilies ?? undefined)
    if (!heldConnections.has(connection)) heldConnections.set(connection, streak)
  }
  const held = [...heldConnections]

  if (held.length > 0) {
    const [firstProvider, first] = held[0]!
    const lines = held.map(([provider, streak]) =>
      `${defaultProviderDisplayName(provider)} (${providerFailureLabel(streak.code)}, left out until ${formatZonedTimestamp(streak.retryAfter) ?? streak.retryAfter})`)
    const names = firstAndCount(held.map(([provider]) => provider))
    return {
      status: CheckStatuses.fail,
      code: 'providers.account.held',
      summary: admission.refused
        ? `This project's checks are on hold: every provider they call failed on its account in each of its last ${PROVIDER_ACCOUNT_FAILURE_STREAK} runs. ${lines.join('; ')}.`
        : `${held.length === 1 ? '1 provider is' : `${held.length} providers are`} left out of this project's checks after failing on its account in each of its last ${PROVIDER_ACCOUNT_FAILURE_STREAK} runs: ${lines.join('; ')}.`,
      remediation: REMEDIATION,
      details: { refused: admission.refused, retryAfter: admission.retryAfter, providers: admission.providers },
      alert: {
        label: admission.refused ? 'AI checks on hold' : `${names} left out of AI checks`,
        line: admission.refused
          ? `Every AI provider this project calls failed on its account ${PROVIDER_ACCOUNT_FAILURE_STREAK} runs in a row, so its checks are paused.`
          : `${names} failed on ${held.length === 1 ? 'its account' : 'their accounts'} ${PROVIDER_ACCOUNT_FAILURE_STREAK} runs in a row, so this project's checks run without ${held.length === 1 ? 'it' : 'them'}.`,
        next: nextStep({ provider: firstProvider, code: first.code }),
      },
    }
  }

  if (!newest) {
    return {
      status: CheckStatuses.skipped,
      code: 'providers.account.no-runs',
      summary: 'This project has no finished AI Visibility check yet, so no provider has been called for it.',
      remediation: null,
    }
  }

  if (newest.failures.length > 0) {
    const lines = newest.failures.map(failure => `${defaultProviderDisplayName(failure.provider)} (${providerFailureLabel(failure.code)})`)
    const names = firstAndCount(newest.failures.map(failure => failure.provider))
    const first = newest.failures[0]!
    const one = newest.failures.length === 1
    return {
      status: CheckStatuses.warn,
      code: 'providers.account.failing',
      summary: `${lines.join(', ')} failed on ${one ? 'its account' : 'their accounts'} in this project's newest check. `
        + `After ${PROVIDER_ACCOUNT_FAILURE_STREAK} such runs in a row, checks leave a provider out until it is fixed.`,
      remediation: REMEDIATION,
      details: { runId: newest.runId, providers: Object.fromEntries(newest.failures.map(failure => [failure.provider, failure.code])) },
      alert: {
        label: first.code === ProviderErrorCodes.PROVIDER_BILLING ? 'AI provider out of credit' : 'AI provider key rejected',
        line: `${names} failed on ${one ? 'its account' : 'their accounts'} in the newest check, so ${one ? 'its' : 'their'} answers are missing.`,
        next: nextStep(first),
      },
    }
  }

  return {
    status: CheckStatuses.ok,
    code: 'providers.account.ok',
    summary: "No provider failed on its account in this project's newest check, and none is left out of its checks.",
    remediation: null,
    details: { runId: newest.runId },
  }
}

const providerAccountFailuresCheck: CheckDefinition = {
  id: CHECK_ID,
  category: CheckCategories.providers,
  scope: CheckScopes.project,
  title: 'Provider accounts',
  run: (ctx) => {
    if (!ctx.project) {
      return { status: CheckStatuses.skipped, code: 'providers.account.no-project', summary: 'Project context required.', remediation: null }
    }
    return gradeProviderAccounts(ctx, ctx.project)
  },
}

export const PROVIDER_ACCOUNT_CHECKS: readonly CheckDefinition[] = [providerAccountFailuresCheck]
