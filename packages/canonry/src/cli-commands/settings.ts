import { bingSettingsUpdateRequestSchema, OperationAccesses, ProviderNames, ProviderQuotaFields, providerSettingsUpdateRequestSchema } from '@canonry/canonry-contracts'
import type { CliCommandSpec } from '../cli-dispatch.js'
import {
  getString,
  getBoolean,
  getStringArray,
  multiStringOption,
  parseIntegerOption,
  requirePositional,
  stringOption,
  unknownSubcommand,
} from '../cli-command-helpers.js'
import { usageError } from '../cli-error.js'

const PROVIDER_USAGE = 'canonry settings provider <name> (--api-key <key> | --remove-key | --base-url <url> | --reset-base-url | --model <model> | --reset-model | --max-concurrent <n> | --max-per-minute <n> | --max-per-day <n> | --reset-quota <field> | --reset-limits)... [--if-revision <revision>] [--format json]'
const PROVIDER_TEST_USAGE = 'canonry settings provider test <name> [--format json]'
const BING_USAGE = 'canonry settings bing (--api-key <key> | --client-id <id> --client-secret <secret>) [--format json]'

const SEO_USAGE = 'canonry settings seo [limits|account|remove-account] [--format json]'
const SEO_LIMIT_OPTIONS = [
  ['per-update', 'maxRunCostMicros'], ['per-day', 'accountDailyLimitMicros'],
  ['per-month', 'accountMonthlyLimitMicros'], ['per-project-month', 'projectMonthlyLimitMicros'],
] as const
const SEO_LIMITS_USAGE = 'canonry settings seo limits [--per-update <usd>] [--per-day <usd>] [--per-month <usd>] [--per-project-month <usd>] [--if-revision <revision>] [--format json]'
const SEO_ACCOUNT_USAGE = 'canonry settings seo account <id> [--provider <provider>] [--label <name>] [--set <field>=<value>]... [--unset <field>]... [--enable|--disable] [--ai-answers on|off] [--end-ai-answers] [--if-revision <revision>] [--format json]'
const SEO_REMOVE_USAGE = 'canonry settings seo remove-account <id> [--end-ai-answers] [--if-revision <revision>] [--format json]'

export const SETTINGS_CLI_COMMANDS: readonly CliCommandSpec[] = [
  {
    path: ['settings', 'provider-info'],
    usage: 'canonry settings provider-info <name> [--format json]',
    run: async input => {
      const { showProviderSettings } = await import('../commands/settings.js')
      const name = requirePositional(input, 0, { command: 'settings.provider-info', usage: 'canonry settings provider-info <name> [--format json]', message: 'provider name is required' })
      await showProviderSettings(name, input.format)
    },
  },
  {
    path: ['settings', 'disconnect-provider'],
    usage: 'canonry settings disconnect-provider <name> [--confirm] [--if-impact-revision <revision>] [--format json]',
    options: { confirm: { type: 'boolean' }, 'if-impact-revision': stringOption() },
    accessFor: ({ values }) => getBoolean(values, 'confirm') ? OperationAccesses.write : OperationAccesses.stored,
    run: async input => {
      const { disconnectProvider } = await import('../commands/settings.js')
      const name = requirePositional(input, 0, { command: 'settings.disconnect-provider', usage: 'canonry settings disconnect-provider <name> [--confirm] [--format json]', message: 'provider name is required' })
      await disconnectProvider(name, { confirm: getBoolean(input.values, 'confirm'), expectedImpactRevision: getString(input.values, 'if-impact-revision'), format: input.format })
    },
  },
  {
    path: ['settings', 'seo'],
    usage: SEO_USAGE,
    help: 'Shows the accounts SEO data is read from and what they may spend. No credential is printed.',
    run: async input => {
      const { showSeoSettings } = await import('../commands/seo-settings.js')
      if (input.positionals[0]) unknownSubcommand(input.positionals[0], { command: 'settings.seo', usage: SEO_USAGE, available: ['limits', 'account', 'remove-account'] })
      await showSeoSettings(input.format)
    },
  },
  {
    path: ['settings', 'seo', 'limits'],
    usage: SEO_LIMITS_USAGE,
    help: 'Limits are in US dollars and cover SEO data only, not AI answers. All four are needed the first time.',
    options: { ...Object.fromEntries(SEO_LIMIT_OPTIONS.map(([option]) => [option, stringOption()])), 'if-revision': stringOption() },
    run: async input => {
      const { saveSeoSettings, usdToMicros } = await import('../commands/seo-settings.js')
      const limits = Object.fromEntries(SEO_LIMIT_OPTIONS.flatMap(([option, key]) => {
        const value = getString(input.values, option)
        return value === undefined ? [] : [[key, usdToMicros(value, `--${option}`)]]
      }))
      if (Object.keys(limits).length === 0) throw usageError(`Error: pass at least one limit\nUsage: ${SEO_LIMITS_USAGE}`, { message: 'pass at least one limit', details: { command: 'settings.seo.limits', usage: SEO_LIMITS_USAGE } })
      await saveSeoSettings({ limits, expectedRevision: getString(input.values, 'if-revision') }, input.format)
    },
  },
  {
    path: ['settings', 'seo', 'account'],
    usage: SEO_ACCOUNT_USAGE,
    help: 'Adds an account, or changes the one with this id. --set takes a field of the provider, as listed by `canonry settings seo`; prices are in US dollars. Leave the credentials out to use the key saved for AI answers. A change that leaves projects without the account their AI checks run on needs --end-ai-answers.',
    options: {
      provider: stringOption(), label: stringOption(), set: multiStringOption(), unset: multiStringOption(),
      enable: { type: 'boolean' }, disable: { type: 'boolean' }, 'ai-answers': stringOption(), 'end-ai-answers': { type: 'boolean' }, 'if-revision': stringOption(),
    },
    run: async input => {
      const { saveSeoAccount } = await import('../commands/seo-settings.js')
      const id = requirePositional(input, 0, { command: 'settings.seo.account', usage: SEO_ACCOUNT_USAGE, message: 'account id is required' })
      const aiAnswers = getString(input.values, 'ai-answers')
      const [enable, disable] = [getBoolean(input.values, 'enable'), getBoolean(input.values, 'disable')]
      const message = aiAnswers !== undefined && aiAnswers !== 'on' && aiAnswers !== 'off' ? '--ai-answers must be on or off'
        : enable && disable ? '--enable conflicts with --disable' : null
      if (message) throw usageError(`Error: ${message}\nUsage: ${SEO_ACCOUNT_USAGE}`, { message, details: { command: 'settings.seo.account', usage: SEO_ACCOUNT_USAGE } })
      await saveSeoAccount(id, {
        provider: getString(input.values, 'provider'), label: getString(input.values, 'label'),
        enabled: enable ? true : disable ? false : undefined,
        aiAnswers: aiAnswers === undefined ? undefined : aiAnswers === 'on',
        set: getStringArray(input.values, 'set') ?? [], unset: getStringArray(input.values, 'unset') ?? [],
        endAiAnswers: getBoolean(input.values, 'end-ai-answers') || undefined,
        expectedRevision: getString(input.values, 'if-revision'), format: input.format,
      })
    },
  },
  {
    path: ['settings', 'seo', 'remove-account'],
    usage: SEO_REMOVE_USAGE,
    help: 'Its saved results stay. Reports that read from it need another account before their next update. Needs --end-ai-answers while projects run AI checks on it.',
    options: { 'end-ai-answers': { type: 'boolean' }, 'if-revision': stringOption() },
    run: async input => {
      const { saveSeoSettings } = await import('../commands/seo-settings.js')
      const id = requirePositional(input, 0, { command: 'settings.seo.remove-account', usage: SEO_REMOVE_USAGE, message: 'account id is required' })
      await saveSeoSettings({ accounts: { [id]: null }, endAiAnswers: getBoolean(input.values, 'end-ai-answers') || undefined, expectedRevision: getString(input.values, 'if-revision') }, input.format)
    },
  },
  {
    path: ['settings', 'reload-providers'],
    usage: 'canonry settings reload-providers [--format json]',
    run: async input => {
      const { reloadProviders } = await import('../commands/settings.js')
      return reloadProviders(input.format)
    },
  },
  {
    // Longer than `settings provider <name>`, so dispatch picks it for `provider test`.
    path: ['settings', 'provider', 'test'],
    usage: PROVIDER_TEST_USAGE,
    help: 'Checks the saved connection with the provider now and changes no settings. Most answer engines answer one tiny prompt on your provider account; Local lists its models; OpenRouter reads its key. Exit 0: connected, or saved but not verifiable for free. Exit 2: the provider refused the settings or did not answer. Exit 1: unknown or unconfigured provider.',
    run: async input => {
      const { testProvider } = await import('../commands/settings.js')
      const name = requirePositional(input, 0, {
        command: 'settings.provider.test',
        usage: PROVIDER_TEST_USAGE,
        message: 'provider name is required (e.g. gemini, openai, claude, perplexity, muse, local, openrouter)',
      })
      await testProvider(name, input.format)
    },
  },
  {
    path: ['settings', 'provider'],
    usage: PROVIDER_USAGE,
    help: 'Change at least one setting. A setting and its reset flag, such as --model and --reset-model, cannot be combined.',
    options: {
      'api-key': stringOption(),
      'base-url': stringOption(),
      model: stringOption(),
      'max-concurrent': stringOption(),
      'max-per-minute': stringOption(),
      'max-per-day': stringOption(),
      'reset-model': { type: 'boolean' },
      'reset-base-url': { type: 'boolean' },
      'remove-key': { type: 'boolean' },
      'reset-limits': { type: 'boolean' },
      'reset-quota': multiStringOption(),
      'if-revision': stringOption(),
    },
    run: async (input) => {
      const { setProvider } = await import('../commands/settings.js')
      const name = requirePositional(input, 0, {
        command: 'settings.provider',
        usage: PROVIDER_USAGE,
        message: 'provider name is required (e.g. gemini, openai, claude, perplexity, muse, local)',
      })
      const apiKey = getString(input.values, 'api-key')
      const baseUrl = getString(input.values, 'base-url')
      const model = getString(input.values, 'model')
      const maxConcurrency = parseIntegerOption(input, 'max-concurrent', {
        command: 'settings.provider',
        usage: PROVIDER_USAGE,
        message: '--max-concurrent must be an integer',
      })
      const maxRequestsPerMinute = parseIntegerOption(input, 'max-per-minute', {
        command: 'settings.provider',
        usage: PROVIDER_USAGE,
        message: '--max-per-minute must be an integer',
      })
      const maxRequestsPerDay = parseIntegerOption(input, 'max-per-day', {
        command: 'settings.provider',
        usage: PROVIDER_USAGE,
        message: '--max-per-day must be an integer',
      })

      const quota =
        maxConcurrency != null || maxRequestsPerMinute != null || maxRequestsPerDay != null
          ? {
              ...(maxConcurrency != null ? { maxConcurrency } : {}),
              ...(maxRequestsPerMinute != null ? { maxRequestsPerMinute } : {}),
              ...(maxRequestsPerDay != null ? { maxRequestsPerDay } : {}),
            }
          : undefined

      const resetQuota = getBoolean(input.values, 'reset-limits')
        ? Object.values(ProviderQuotaFields)
        : getStringArray(input.values, 'reset-quota')
      const resetModel = getBoolean(input.values, 'reset-model')
      const removeKey = getBoolean(input.values, 'remove-key')
      const resetBaseUrl = getBoolean(input.values, 'reset-base-url')
      const reset = resetModel || removeKey || resetQuota || resetBaseUrl
        ? { ...(resetBaseUrl ? { baseUrl: true } : {}), ...(resetModel ? { model: true } : {}), ...(removeKey ? { apiKey: true } : {}), ...(resetQuota ? { quota: resetQuota } : {}) }
        : undefined
      const mutation = { apiKey, baseUrl, model, quota, reset }
      if (Object.values(mutation).every(value => value === undefined)) {
        const required = name === ProviderNames.local ? 'base-url' : 'api-key'
        const message = required === 'base-url' ? '--base-url is required for the local provider' : '--api-key is required'
        throw usageError(`Error: ${message}\nUsage: ${PROVIDER_USAGE}`, {
          message,
          details: { command: 'settings.provider', usage: PROVIDER_USAGE, required: [required] },
        })
      }
      const parsed = providerSettingsUpdateRequestSchema.safeParse({ ...mutation, expectedRevision: getString(input.values, 'if-revision') })
      if (!parsed.success) {
        const message = parsed.error.issues.map(issue => issue.message).join('; ')
        throw usageError(`Error: ${message}\nUsage: ${PROVIDER_USAGE}`, { message, details: { command: 'settings.provider', usage: PROVIDER_USAGE } })
      }
      await setProvider(name, { ...parsed.data, format: input.format })
    },
  },
  {
    path: ['settings', 'google'],
    usage: 'canonry settings google --client-id <id> --client-secret <secret> [--target local|server] [--format json]',
    options: {
      'client-id': stringOption(),
      'client-secret': stringOption(),
      target: stringOption(),
    },
    run: async (input) => {
      const { setGoogleAuth } = await import('../commands/settings.js')
      const clientId = getString(input.values, 'client-id')
      const clientSecret = getString(input.values, 'client-secret')
      if (!clientId || !clientSecret) {
        throw usageError(
          'Error: --client-id and --client-secret are both required\nUsage: canonry settings google --client-id <id> --client-secret <secret> [--format json]',
          {
            message: '--client-id and --client-secret are both required',
            details: {
              command: 'settings.google',
              usage: 'canonry settings google --client-id <id> --client-secret <secret> [--format json]',
              required: ['client-id', 'client-secret'],
            },
          },
        )
      }
      const target = getString(input.values, 'target') ?? 'local'
      if (target !== 'local' && target !== 'server') {
        throw usageError(
          'Error: invalid --target; must be local or server\nUsage: canonry settings google --client-id <id> --client-secret <secret> [--target local|server] [--format json]',
          {
            message: 'invalid --target; must be local or server',
            details: {
              command: 'settings.google',
              usage: 'canonry settings google --client-id <id> --client-secret <secret> [--target local|server] [--format json]',
              option: 'target',
              value: target,
            },
          },
        )
      }
      await setGoogleAuth({
        clientId,
        clientSecret,
        target,
        format: input.format,
      })
    },
  },
  {
    path: ['settings', 'bing'],
    usage: BING_USAGE,
    options: {
      'api-key': stringOption(),
      'client-id': stringOption(),
      'client-secret': stringOption(),
    },
    run: async (input) => {
      const update = bingSettingsUpdateRequestSchema.safeParse({
        apiKey: getString(input.values, 'api-key'),
        clientId: getString(input.values, 'client-id'),
        clientSecret: getString(input.values, 'client-secret'),
      })
      if (!update.success) {
        const message = 'Pass --api-key, or --client-id and --client-secret together'
        throw usageError(`Error: ${message}\nUsage: ${BING_USAGE}`, { message, details: { command: 'settings.bing', usage: BING_USAGE } })
      }
      const { setBing } = await import('../commands/settings.js')
      await setBing(update.data, input.format)
    },
  },
  {
    path: ['settings'],
    usage: 'canonry settings [provider|provider-info|disconnect-provider|reload-providers|seo|google|bing] [args]',
    run: async (input) => {
      const { showSettings } = await import('../commands/settings.js')
      const subcommand = input.positionals[0]
      if (!subcommand) {
        await showSettings(input.format)
        return
      }

      unknownSubcommand(subcommand, {
        command: 'settings',
        usage: 'canonry settings [provider|provider-info|disconnect-provider|reload-providers|google] [args]',
        available: ['provider', 'provider-info', 'disconnect-provider', 'reload-providers', 'google'],
      })
    },
  },
]
