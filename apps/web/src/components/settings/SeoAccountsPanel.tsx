import { useState, type FormEvent, type ReactNode } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { getApiV1SettingsSeoOptions, putApiV1SettingsSeoMutation } from '@canonry/canonry-api-client/react-query'
import {
  SeoAccountFieldKinds, SeoAccountSources,
  type SeoSettingsDto, type SeoSettingsUpdate, type SeoSpendingLimits,
} from '@canonry/canonry-contracts'
import { heyClient, isEmbed, isPublicDemo } from '../../api.js'
import { useAccount } from '../../contexts/account-context.js'
import { asyncHandler } from '../../lib/async-handler.js'
import { extractErrorMessage } from '../../lib/extract-error-message.js'
import { seoReportNames } from '../../lib/seo-report-names.js'
import { addToast } from '../../lib/toast-store.js'
import { invalidateProjectQueryDomain } from '../../queries/query-invalidation.js'
import { Field, Fields, Saves, Tick } from '../shared/SettingRows.js'
import { Button } from '../ui/button.js'

type Account = SeoSettingsDto['accounts'][number]
type Provider = SeoSettingsDto['providers'][number]
type LimitText = Record<keyof SeoSpendingLimits, string>

const MICROS = 1_000_000
const LIMITS: readonly { key: keyof SeoSpendingLimits; label: string; start: string }[] = [
  { key: 'maxRunCostMicros', label: 'One update', start: '5' },
  { key: 'accountDailyLimitMicros', label: 'One account, per day', start: '10' },
  { key: 'accountMonthlyLimitMicros', label: 'One account, per month', start: '50' },
  { key: 'projectMonthlyLimitMicros', label: 'One project, per month', start: '25' },
]
const LIMITS_HELP = 'Updates stop when spending reaches a limit, so the last request can go over it. AI answers are not counted here.'

const toMicros = (usd: string) => Math.round(Number(usd) * MICROS)
const toUsd = (micros: number) => String(micros / MICROS)

function limitText(limits: SeoSpendingLimits | null): LimitText {
  return Object.fromEntries(LIMITS.map(({ key, start }) => [key, limits ? toUsd(limits[key]) : start])) as LimitText
}

function limitsOf(text: LimitText): SeoSpendingLimits {
  return Object.fromEntries(LIMITS.map(({ key }) => [key, toMicros(text[key])])) as SeoSpendingLimits
}

function LimitFields({ value, onChange }: { value: LimitText; onChange: (next: LimitText) => void }) {
  return (
    <fieldset className="grid gap-3">
      <legend className="mb-3 text-copy-15-strong text-primary">Spending limits in USD</legend>
      <Fields>
        {LIMITS.map(({ key, label }) => (
          <Field key={key} label={label} third>
            <input type="number" inputMode="decimal" min="0.000001" step="any" required value={value[key]} onChange={event => onChange({ ...value, [key]: event.target.value })} />
          </Field>
        ))}
      </Fields>
      <p className="text-copy-14 text-secondary">{LIMITS_HELP}</p>
    </fieldset>
  )
}

/** A free account id: the provider's own, or with a number after it. */
function newAccountId(provider: string, accounts: readonly Account[]): string {
  let id = provider
  for (let count = 2; accounts.some(account => account.id === id); count++) id = `${provider}-${count}`
  return id
}

interface FormProps {
  settings: SeoSettingsDto
  saving: boolean
  error: string | null
  onSave: (update: SeoSettingsUpdate, done: string) => Promise<void>
  onCancel: () => void
}

function AccountForm({ settings, account, saving, error, onSave, onCancel }: FormProps & { account: Account | null }) {
  const [providerId, setProviderId] = useState(account?.provider ?? settings.providers[0]!.id)
  const provider = settings.providers.find(item => item.id === providerId)!
  const [label, setLabel] = useState(account?.label ?? '')
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(Object.entries(account?.prices ?? {}).map(([key, micros]) => [key, toUsd(micros)])))
  const [sharedPick, setSharedPick] = useState(account ? account.source !== SeoAccountSources.own : null)
  const [aiAnswers, setAiAnswers] = useState(account?.aiAnswers ?? false)
  const [limits, setLimits] = useState(() => limitText(null))
  const shared = provider.keySavedForAiAnswers && (sharedPick ?? true)
  const endsAiAnswers = (account?.aiAnswerProjectCount ?? 0) > 0 && (shared || !aiAnswers)
  const isPrice = (field: Provider['fields'][number]) => field.kind === SeoAccountFieldKinds['usd-micros']
  const fields = provider.fields.filter(field => isPrice(field) || !shared)

  async function submit(event: FormEvent) {
    event.preventDefault()
    const typed = provider.fields.flatMap((field): [string, string | number | null][] => {
      if (!isPrice(field) && shared) return account?.savedFields.includes(field.key) ? [[field.key, null]] : []
      const value = values[field.key]?.trim()
      return value ? [[field.key, isPrice(field) ? toMicros(value) : value]] : []
    })
    await onSave({
      ...(settings.limits ? {} : { limits: limitsOf(limits) }),
      ...(endsAiAnswers ? { endAiAnswers: true } : {}),
      accounts: {
        [account?.id ?? newAccountId(provider.id, settings.accounts)]: {
          ...(account ? {} : { provider: provider.id }),
          label: label.trim() || provider.displayName,
          ...(settings.aiAnswersAllowed ? { aiAnswers: !shared && aiAnswers } : {}),
          ...(typed.length ? { values: Object.fromEntries(typed) } : {}),
        },
      },
    }, account ? 'Account saved' : 'Account added')
  }

  return (
    <form className="grid gap-6" onSubmit={asyncHandler(submit)}>
      <Fields>
        {!account && (
          <Field label="Provider" help={seoReportNames(provider.reports).join(', ')}>
            <select value={providerId} onChange={event => { setProviderId(event.target.value as Provider['id']); setValues({}); setSharedPick(null) }}>
              {settings.providers.map(item => <option key={item.id} value={item.id}>{item.displayName}</option>)}
            </select>
          </Field>
        )}
        <Field label="Name" help="Shown wherever someone picks a source">
          <input type="text" maxLength={120} placeholder={provider.displayName} value={label} onChange={event => setLabel(event.target.value)} />
        </Field>
        {provider.keySavedForAiAnswers && (
          <Field label="Sign in with">
            <select value={shared ? 'shared' : 'own'} onChange={event => setSharedPick(event.target.value === 'shared')}>
              <option value="shared">The key saved under AI engines</option>
              <option value="own">Another {provider.displayName} account</option>
            </select>
          </Field>
        )}
        {fields.map(field => {
          const saved = account?.savedFields.includes(field.key) ?? false
          const secret = field.kind === SeoAccountFieldKinds.secret
          const help: ReactNode = field.help ?? (saved ? 'Saved. Leave empty to keep it'
            : <a href={provider.keyUrl} target="_blank" rel="noopener noreferrer" className="text-link hover:underline">Find it at {provider.displayName} ↗</a>)
          return (
            <Field key={field.key} label={field.label} help={help}>
              <input
                type={isPrice(field) ? 'number' : secret ? 'password' : 'text'}
                {...(isPrice(field) ? { min: '0.000001', step: 'any' } : { autoComplete: secret ? 'new-password' : 'off' })}
                required={isPrice(field) || !saved}
                value={values[field.key] ?? ''}
                onChange={event => setValues(current => ({ ...current, [field.key]: event.target.value }))}
              />
            </Field>
          )
        })}
      </Fields>
      {!shared && settings.aiAnswersAllowed && (
        <div>
          <Tick label="Also use this account for AI answers" checked={aiAnswers} onChange={setAiAnswers} />
          {endsAiAnswers && <p className="text-copy-14 text-caution">{aiProjects(account!.aiAnswerProjectCount)} through this account. Saving makes them skip those engines.</p>}
          <p className="text-copy-14 text-secondary">AI checks can then ask through {provider.displayName}, once a project turns it on. The spending limits do not cover that cost.</p>
        </div>
      )}
      {!settings.limits && <LimitFields value={limits} onChange={setLimits} />}
      <Saves primaryType="submit" primaryLabel={saving ? 'Saving…' : account ? 'Save account' : 'Add account'} saving={saving} onCancel={onCancel} status={error} statusTone="negative" />
    </form>
  )
}

function LimitsForm({ settings, saving, error, onSave, onCancel }: FormProps) {
  const [limits, setLimits] = useState(() => limitText(settings.limits))
  return (
    <form className="grid gap-6" onSubmit={asyncHandler(async event => { event.preventDefault(); await onSave({ limits: limitsOf(limits) }, 'Spending limits saved') })}>
      <LimitFields value={limits} onChange={setLimits} />
      <Saves primaryType="submit" primaryLabel={saving ? 'Saving…' : 'Save limits'} saving={saving} onCancel={onCancel} status={error} statusTone="negative" />
    </form>
  )
}

const aiProjects = (count: number) => count === 1 ? '1 project runs AI checks' : `${count} projects run AI checks`

function accountNote(account: Account): string {
  const projects = account.projectCount === 0 ? 'No project uses it' : account.projectCount === 1 ? 'Used by 1 project' : `Used by ${account.projectCount} projects`
  return [
    seoReportNames(account.reports).join(', '),
    ...(account.source === SeoAccountSources.missing ? ['Needs a login or key'] : account.source === SeoAccountSources['ai-answers'] ? ['Uses the key under AI engines'] : []),
    ...(account.aiAnswerProjectCount > 0 ? [aiProjects(account.aiAnswerProjectCount)] : account.aiAnswers ? ['Also used for AI answers'] : []),
    ...(account.enabled ? [] : ['Off']),
    projects,
  ].join(' · ')
}

type Editing = { kind: 'add' } | { kind: 'account' | 'remove'; id: string } | { kind: 'limits' } | null

/** The accounts SEO data is read from, and what they may spend. Saving never starts an update. */
export function SeoAccountsPanel() {
  const { canWrite } = useAccount()
  const queryClient = useQueryClient()
  const query = useQuery({ ...getApiV1SettingsSeoOptions({ client: heyClient }), retry: false })
  const save = useMutation({ ...putApiV1SettingsSeoMutation({ client: heyClient }), meta: { skipGlobalErrorToast: true } })
  const [editing, setEditing] = useState<Editing>(null)
  /** What the open form was filled from. Someone else's save since then must not be overwritten by it. */
  const [openedAt, setOpenedAt] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  if (query.isPending) return <p role="status" className="text-copy-14 text-secondary">Loading search data accounts…</p>
  if (query.isError) {
    return (
      <div className="flex flex-wrap items-center gap-3">
        <p role="alert" className="text-copy-14 text-negative">Could not load search data accounts.</p>
        <Button type="button" size="sm" variant="outline" onClick={() => { void query.refetch() }}>Retry</Button>
      </div>
    )
  }
  const settings = query.data
  const editable = settings.editable && canWrite && !isPublicDemo() && !isEmbed()

  function edit(next: Editing) {
    setError(null)
    setOpenedAt(next && settings.revision)
    setEditing(next)
  }

  async function onSave(update: SeoSettingsUpdate, done: string) {
    setError(null)
    try {
      await save.mutateAsync({ body: { ...update, expectedRevision: openedAt ?? settings.revision } })
      edit(null)
      addToast({ title: done, tone: 'positive', dedupeKey: 'settings:seo', dedupeMode: 'replace' })
    } catch (cause) {
      setError(extractErrorMessage(cause))
    }
    const [latest] = await Promise.all([query.refetch(), queryClient.invalidateQueries({ queryKey: ['settings'] }), invalidateProjectQueryDomain(queryClient, 'seo')])
    if (openedAt && latest.data && latest.data.revision !== openedAt) {
      setOpenedAt(null)
      setEditing(null)
    }
  }

  const form = { settings, saving: save.isPending, error, onSave, onCancel: () => edit(null) }
  return (
    <div className="grid gap-6">
      {settings.notEditableReason && <p>{settings.notEditableReason}</p>}
      {!settings.enabled && settings.limits && (
        <div className="flex flex-wrap items-center gap-3">
          <p>Search data is off. No project can update it.</p>
          {editable && <Button type="button" size="sm" variant="outline" disabled={save.isPending} onClick={asyncHandler(() => onSave({ enabled: true }, 'Search data is on'))}>Turn on</Button>}
        </div>
      )}
      {settings.accounts.length > 0 && (
        <ul className="max-w-[664px] divide-y divide-(--line-row) border-y border-(--line-row)">
          {settings.accounts.map(account => (
            <li key={account.id} className="py-3">
              <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
                <div className="min-w-0 flex-1 basis-60">
                  <p className="text-copy-15 text-primary [overflow-wrap:anywhere]">{account.label}</p>
                  <p className="text-copy-13 text-secondary">{accountNote(account)}</p>
                </div>
                {editable && editing === null && (
                  <div className="flex gap-2">
                    {!account.enabled && <Button type="button" size="sm" variant="outline" aria-label={`Turn on ${account.label}`} disabled={save.isPending} onClick={asyncHandler(() => onSave({ accounts: { [account.id]: { enabled: true } } }, 'Account is on'))}>Turn on</Button>}
                    <Button type="button" size="sm" variant="outline" aria-label={`Edit ${account.label}`} onClick={() => edit({ kind: 'account', id: account.id })}>Edit</Button>
                    <Button type="button" size="sm" variant="outline" aria-label={`Remove ${account.label}`} onClick={() => edit({ kind: 'remove', id: account.id })}>Remove</Button>
                  </div>
                )}
              </div>
              {editing?.kind === 'account' && editing.id === account.id && <div className="pt-4"><AccountForm {...form} account={account} /></div>}
              {editing?.kind === 'remove' && editing.id === account.id && (
                <div className="grid gap-4 pt-4">
                  <p>Saved results stay. {account.projectCount > 0 ? 'Reports that read from this account need another one before their next update.' : account.aiAnswerProjectCount > 0 ? '' : 'No project reads from it.'}{account.aiAnswerProjectCount > 0 && ` ${aiProjects(account.aiAnswerProjectCount)} through this account, and will skip those engines.`}</p>
                  <Saves destructive primaryLabel="Remove account" saving={save.isPending} onSave={() => { void onSave({ accounts: { [account.id]: null }, ...(account.aiAnswerProjectCount > 0 ? { endAiAnswers: true } : {}) }, 'Account removed') }} onCancel={() => edit(null)} status={error} statusTone="negative" />
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {editing?.kind === 'add' && <AccountForm {...form} account={null} />}
      {editing?.kind === 'limits' && <LimitsForm {...form} />}
      {settings.limits && editing?.kind !== 'limits' && (
        <p className="text-copy-14 text-secondary">Spending limits: {LIMITS.map(({ key, label }) => `$${toUsd(settings.limits![key])} ${label.toLowerCase()}`).join(' · ')}</p>
      )}
      {editable && editing === null && (
        <div className="flex flex-wrap gap-3">
          <Button type="button" variant={settings.accounts.length ? 'outline' : 'default'} onClick={() => edit({ kind: 'add' })}>Add an account</Button>
          {settings.limits && <Button type="button" variant="outline" onClick={() => edit({ kind: 'limits' })}>Change limits</Button>}
        </div>
      )}
      {editing === null && error && <p role="alert" className="text-copy-14 text-negative">{error}</p>}
    </div>
  )
}
