import { SeoAccountFieldKinds, SeoAccountSources, seoAccountUpdateSchema, type SeoSettingsDto, type SeoSettingsUpdate } from '@canonry/canonry-contracts'
import { usageError, isMachineFormat } from '../cli-error.js'
import { createApiClient } from '../client.js'
import { printJson } from '../cli-output.js'

const MICROS = 1_000_000

export function usdToMicros(value: string, name: string): number {
  const micros = Math.round(Number(value) * MICROS)
  if (!value.trim() || !Number.isSafeInteger(micros) || micros <= 0) throw usageError(`Error: ${name} must be an amount in US dollars above 0`, { message: `${name} must be an amount in US dollars above 0` })
  return micros
}

const usd = (micros: number) => `$${micros / MICROS}`

function printSettings(settings: SeoSettingsDto): void {
  console.log(`SEO data: ${settings.enabled ? 'on' : 'off'}`)
  if (settings.notEditableReason) console.log(`  ${settings.notEditableReason}`)
  if (settings.notEditableReason && !settings.providers.length) return
  const { limits } = settings
  console.log(limits
    ? `  Limits: ${usd(limits.maxRunCostMicros)} per update · ${usd(limits.accountDailyLimitMicros)} per account a day · ${usd(limits.accountMonthlyLimitMicros)} per account a month · ${usd(limits.projectMonthlyLimitMicros)} per project a month`
    : '  Limits: not set. Set them before the first account.')
  for (const account of settings.accounts) {
    const source = { [SeoAccountSources.own]: 'own credentials', [SeoAccountSources['ai-answers']]: 'the key saved for AI answers', [SeoAccountSources.missing]: 'no credentials yet' }[account.source]
    console.log(`${account.label} (${account.id}, ${account.provider}): ${account.enabled ? 'on' : 'off'} · ${source}${account.aiAnswers ? ' · also used for AI answers' : ''}`)
    console.log(`  Reports: ${account.reports.join(', ')}`)
    console.log(`  Projects: ${account.projectCount}${account.aiAnswerProjectCount ? ` · AI checks: ${account.aiAnswerProjectCount}` : ''}`)
  }
  for (const provider of settings.providers) console.log(`Can add ${provider.id}: ${provider.fields.map(field => field.key).join(', ')} (${provider.keyUrl})`)
  console.log(`Revision: ${settings.revision}`)
}

export async function showSeoSettings(format?: string): Promise<void> {
  const settings = await createApiClient().getSeoSettings()
  if (isMachineFormat(format)) printJson(settings)
  else printSettings(settings)
}

export async function saveSeoSettings(update: SeoSettingsUpdate, format?: string): Promise<void> {
  const settings = await createApiClient().updateSeoSettings(update)
  if (isMachineFormat(format)) printJson(settings)
  else {
    console.log('SEO settings saved. No update started.')
    printSettings(settings)
  }
}

export async function saveSeoAccount(id: string, input: {
  provider?: string; label?: string; enabled?: boolean; aiAnswers?: boolean
  set: string[]; unset: string[]; endAiAnswers?: boolean; expectedRevision?: string; format?: string
}): Promise<void> {
  const { set, unset, endAiAnswers, expectedRevision, format, ...account } = input
  const current = await createApiClient().getSeoSettings()
  const provider = input.provider ?? current.accounts.find(item => item.id === id)?.provider
  const fields = current.providers.find(item => item.id === provider)?.fields ?? []
  const values: Record<string, string | number | null> = Object.fromEntries(unset.map(key => [key, null]))
  for (const entry of set) {
    const separator = entry.indexOf('=')
    if (separator < 1) throw usageError('Error: --set takes <field>=<value>', { message: '--set takes <field>=<value>' })
    const [key, value] = [entry.slice(0, separator), entry.slice(separator + 1)]
    values[key] = fields.find(field => field.key === key)?.kind === SeoAccountFieldKinds['usd-micros'] ? usdToMicros(value, `--set ${key}`) : value
  }
  const parsed = seoAccountUpdateSchema.safeParse({ ...account, ...(Object.keys(values).length ? { values } : {}) })
  if (!parsed.success) {
    const message = parsed.error.issues.map(issue => `${issue.path.join('.')}: ${issue.message}`).join('; ')
    throw usageError(`Error: ${message}`, { message })
  }
  await saveSeoSettings({ accounts: { [id]: parsed.data }, endAiAnswers, expectedRevision }, format)
}
