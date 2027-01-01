import crypto from 'node:crypto'
import { writeAuditLog, type ApiRoutesOptions, type HostTrust } from '@canonry/canonry-api-routes'
import { SeoFundingModes, seoInstallConfigSchema, type SeoInstallConfig } from '@canonry/canonry-config'
import {
  SeoAccountFieldKinds, SeoAccountSources, compareText, forbidden, notFound, operationInProgress, validationError,
  type SeoAccountUpdate, type SeoSettingsDto, type SeoSettingsUpdate,
} from '@canonry/canonry-contracts'
import { seoProfiles } from '@canonry/canonry-db'
import type { CanonryConfig } from './config.js'
import { assertSeoAccountsIdle, borrowedSeoAccount, seoAdapterFor } from './provider-accounts.js'
import { assertProviderReloadKeepsPendingBatches } from './provider-reload-batch-guard.js'
import { configuredProviderEntries } from './provider-runtime-config.js'
import { isConfigWritable, readSavedConfig, type ProviderSettingsHost } from './provider-settings.js'
import { seoVendorOf, seoVendors, type SeoConnection } from './seo-vendors.js'

type SeoAuditContext = Parameters<NonNullable<ApiRoutesOptions['onSeoSettingsUpdate']>>[1]

interface SeoSettingsHost extends Pick<ProviderSettingsHost, 'config' | 'configPath' | 'db' | 'registry' | 'apiAdapters' | 'browserAdapter' | 'executingBatches' | 'refreshSummary'> {
  persist: (seo: SeoInstallConfig) => void
  /** How many projects' AI checks ask this provider: their own list, their schedule or their published setup. */
  aiAnswerProjects: (provider: string) => number
}

/** A connection's saved vendor fields, which Settings names but shows only where they are a price. */
function savedFields(connection: SeoConnection) {
  const saved = connection as Record<string, unknown>
  return seoVendorOf(connection).fields.filter(field => saved[field.key] !== undefined).map(field => ({ ...field, value: saved[field.key] }))
}

function fieldsOf(connection: SeoConnection | undefined): string {
  return JSON.stringify(connection && savedFields(connection).map(field => [field.key, field.value]))
}

function credentialsOf(connection: SeoConnection | undefined): string {
  return JSON.stringify(connection && savedFields(connection).filter(field => field.kind !== SeoAccountFieldKinds['usd-micros']).map(field => [field.key, field.value]))
}

const isHosted = (seo: SeoInstallConfig | undefined) => seo?.fundingMode === SeoFundingModes.hosted

/**
 * A hosted install's customers may be its administrators, and the host pays. So its accounts
 * and amounts are only for an operator key or an account the host listed, and nobody else.
 */
function withheldFrom(caller: HostTrust, seo: SeoInstallConfig | undefined): boolean {
  return isHosted(seo) && !caller.operator && !(caller.accountId !== null && seo?.managers?.includes(caller.accountId))
}

/** The accounts SEO data is read from and what they may spend. It never calls a provider or starts an update. */
export function createSeoSettingsController(host: SeoSettingsHost) {
  function notEditableReason(withheld: boolean): string | null {
    if (withheld) return 'This hosted install manages its own search data accounts.'
    if (!host.configPath || !isConfigWritable(host.configPath)) return 'This deployment manages a read-only configuration file. Change search data accounts on the host.'
    return null
  }

  function describe(saved: CanonryConfig, caller: HostTrust): SeoSettingsDto {
    const { seo } = saved
    const withheld = withheldFrom(caller, seo)
    const reason = notEditableReason(withheld)
    const summary = {
      enabled: seo?.enabled ?? false,
      editable: reason === null,
      notEditableReason: reason,
      aiAnswersAllowed: !isHosted(seo),
      revision: crypto.createHmac('sha256', host.config.apiKey).update(JSON.stringify(seo ?? null)).digest('hex'),
    }
    if (withheld) return { ...summary, limits: null, accounts: [], providers: [] }
    const projectsByAccount = new Map<string, Set<string>>()
    for (const { projectId, input } of host.db.select({ projectId: seoProfiles.projectId, input: seoProfiles.input }).from(seoProfiles).all()) {
      projectsByAccount.set(input.connectionId, (projectsByAccount.get(input.connectionId) ?? new Set()).add(projectId))
    }
    return {
      ...summary,
      limits: seo?.policy ?? null,
      accounts: Object.entries(seo?.connections ?? {}).map(([id, connection]) => {
        const vendor = seoVendorOf(connection)
        const fields = savedFields(connection)
        return {
          id, provider: connection.provider, label: connection.label, enabled: connection.enabled,
          source: seoAdapterFor(connection, saved) === null ? SeoAccountSources.missing
            : vendor.usesSavedKey(connection) ? SeoAccountSources['ai-answers'] : SeoAccountSources.own,
          aiAnswers: summary.aiAnswersAllowed && connection.aiAnswers === true,
          savedFields: fields.map(field => field.key),
          prices: Object.fromEntries(fields.flatMap(field => field.kind === SeoAccountFieldKinds['usd-micros'] ? [[field.key, Number(field.value)]] : [])),
          reports: [...vendor.reports],
          aiAnswerProjectCount: borrowedSeoAccount(connection.provider, saved)?.id === id ? host.aiAnswerProjects(connection.provider) : 0,
          projectCount: projectsByAccount.get(id)?.size ?? 0,
        }
      }).sort((left, right) => compareText(left.label, right.label)),
      providers: seoVendors().map(({ id, vendor }) => ({
        id, displayName: vendor.displayName, keyUrl: vendor.keyUrl, reports: [...vendor.reports], fields: [...vendor.fields],
        keySavedForAiAnswers: Boolean(saved.providers?.[id]?.apiKey),
      })),
    }
  }

  /** The connection after one update, not yet validated as a whole. */
  function changed(id: string, before: SeoConnection | undefined, update: SeoAccountUpdate): unknown {
    const provider = before?.provider ?? update.provider
    const vendor = seoVendors().find(item => item.id === provider)?.vendor
    // Ids written into the config file by hand may hold anything, and stay editable.
    if (!before && !/^\w[\w-]*$/.test(id)) throw validationError('Use letters, digits, hyphens and underscores for an account id.')
    if (!provider || !vendor) throw validationError(`Name the provider of the new account "${id}".`)
    if (update.provider && update.provider !== provider) throw validationError(`"${id}" is a ${vendor.displayName} account. Add another account for a different provider, so their results stay apart.`)
    const { label = before?.label ?? vendor.displayName, enabled = before?.enabled ?? true, aiAnswers = before?.aiAnswers } = update
    const next: Record<string, unknown> = { ...before, provider, label, enabled, aiAnswers }
    for (const [key, value] of Object.entries(update.values ?? {})) {
      if (!vendor.fields.some(field => field.key === key)) throw validationError(`${vendor.displayName} has no field "${key}". It takes: ${vendor.fields.map(field => field.key).join(', ')}.`)
      if (value === null) delete next[key]
      else next[key] = value
    }
    return next
  }

  function update(input: SeoSettingsUpdate, audit: SeoAuditContext, caller: HostTrust): SeoSettingsDto {
    const saved = readSavedConfig(host)
    const current = describe(saved, caller)
    if (current.notEditableReason) throw forbidden(current.notEditableReason)
    if (input.expectedRevision !== undefined && input.expectedRevision !== current.revision) {
      throw operationInProgress('Search data settings changed. Read them again before saving.', { reason: 'seo-settings-changed' })
    }
    const before = saved.seo
    const hosted = isHosted(before)
    if (hosted && Object.values(input.accounts ?? {}).some(account => account?.aiAnswers)) throw validationError('A hosted install never uses its search data accounts for AI answers.')
    const connections: Record<string, unknown> = { ...before?.connections }
    for (const [id, account] of Object.entries(input.accounts ?? {})) {
      const existing = before && Object.hasOwn(before.connections, id) ? before.connections[id] : undefined
      if (account === null) {
        if (!existing) throw notFound('SEO account', id)
        delete connections[id]
      } else connections[id] = changed(id, existing, account)
    }
    if (!before && Object.keys({ ...input.limits }).length < Object.keys(seoInstallConfigSchema.shape.policy.shape).length) {
      throw validationError('Set all four spending limits before the first account.')
    }
    const parsed = seoInstallConfigSchema.safeParse({
      enabled: input.enabled ?? before?.enabled ?? true,
      fundingMode: before?.fundingMode ?? SeoFundingModes['self-hosted'],
      policy: { ...before?.policy, ...input.limits },
      managers: before?.managers,
      connections,
    })
    // Issues name a field and a rule, never the value that broke it.
    if (!parsed.success) throw validationError(parsed.error.issues.map(issue => `${issue.path.slice(-1).join('')}: ${issue.message}`).join('; '), { fields: parsed.error.issues.map(issue => issue.path.join('.')) })
    const seo = parsed.data
    const stranded = current.accounts.find(account => account.aiAnswerProjectCount > 0 && !borrowedSeoAccount(account.provider, { ...saved, seo }))
    if (stranded && !input.endAiAnswers) {
      throw validationError(`${stranded.aiAnswerProjectCount === 1 ? '1 project asks' : `${stranded.aiAnswerProjectCount} projects ask`} AI engines through "${stranded.label}". They would skip those engines until another account is saved. Confirm with endAiAnswers.`, { reason: 'ai-answers-in-use', accountId: stranded.id, projectCount: stranded.aiAnswerProjectCount })
    }
    // A price counts too: a running update is checked against the price it was accepted at.
    assertSeoAccountsIdle(host.db, Object.keys(before?.connections ?? {}).filter(id => {
      const was = before!.enabled && before!.connections[id]!.enabled
      const next = seo.connections[id]
      return was && (!seo.enabled || !next?.enabled || fieldsOf(before!.connections[id]) !== fieldsOf(next))
    }))

    // AI answers may gain or lose the account they run on.
    const nextConfig = { ...host.config, seo }
    const registrations = configuredProviderEntries(nextConfig, host.apiAdapters, host.browserAdapter)
    assertProviderReloadKeepsPendingBatches(host.db, host.registry.getAll(), registrations, host.executingBatches())
    const ids = [...new Set([...Object.keys(before?.connections ?? {}), ...Object.keys(seo.connections)])]
    host.db.transaction(() => {
      writeAuditLog(host.db, {
        ...audit, projectId: null, action: 'seo.settings.updated', entityType: 'seo-settings', entityId: 'seo',
        // Everyone who reads this install's history reads this, a hosted install's customers included.
        diff: hosted ? { detailsWithheld: true } : {
          enabled: { before: before?.enabled ?? null, after: seo.enabled },
          limits: { before: before?.policy ?? null, after: seo.policy },
          accounts: ids.flatMap(id => {
            const [was, next] = [before?.connections[id], seo.connections[id]]
            if (JSON.stringify(was) === JSON.stringify(next)) return []
            const shown = (connection: SeoConnection | undefined) => connection ? { provider: connection.provider, label: connection.label, enabled: connection.enabled, aiAnswers: connection.aiAnswers === true } : null
            return [{ id, before: shown(was), after: shown(next), ...(credentialsOf(was) === credentialsOf(next) ? {} : { credentialsChanged: true }) }]
          }),
        },
      })
      host.persist(seo)
    })
    host.config.seo = seo
    host.registry.replace(registrations)
    host.refreshSummary()
    return describe(readSavedConfig(host), caller)
  }

  return { read: (caller: HostTrust) => describe(readSavedConfig(host), caller), update }
}
