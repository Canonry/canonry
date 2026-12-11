import type { CliCommandSpec, CliValues } from '../cli-dispatch.js'
import {
  getBoolean,
  getString,
  getStringArray,
  multiStringOption,
  requirePositional,
  requireProject,
  stringOption,
  unknownSubcommand,
} from '../cli-command-helpers.js'
import { usageError } from '../cli-error.js'
import {
  competitorAutoAliasModeSchema,
  OperationAccesses,
  gbpNegativeReviewMaxStarsSchema,
  providerDispatchModeSchema,
  SITE_AUDIT_MAX_PAGE_LIMIT,
  siteAuditPageBudgetSchema,
  suggestedBrandName,
  type CompetitorAutoAliasMode,
  type ProviderDispatchModesMap,
} from '@canonry/canonry-contracts'
import type { MeasurementUpdateFlags } from '../commands/project.js'

export const PROJECT_CLI_COMMANDS: readonly CliCommandSpec[] = [
  {
    path: ['project', 'create'],
    usage: 'canonry project create <name> [--create-only] [--domain <domain>] [--owned-domain <domain>...] [--owned-url <host/path>...] [--alias <name>...] [--qualified-alias <name>...] [--country <code>] [--language <lang>] [--display-name <name>] [--provider <name>...] [--provider-model provider=model...] [--dispatch-mode provider=sync|batch...] [--site-audit-max-pages <1-50000|full>] [--site-audit-domain <domain>...] [--format json]',
    help: 'Create or update a project. Use --create-only to refuse a name collision. Pass --domain for the public site to scan; without --display-name, the brand name comes from the domain ("summit-roofing.com" gives "Summit Roofing"). Repeat --owned-url to count citations to specific paths on shared sites such as github.com/owner/repo. --site-audit-domain makes every Agent Readiness scan also cover that owned domain, which must also be an --owned-domain. Provider credentials are not required for Agent Readiness.',
    options: {
      'create-only': { type: 'boolean' },
      domain: { type: 'string', short: 'd' },
      'owned-domain': multiStringOption(),
      'owned-url': multiStringOption(),
      alias: multiStringOption(),
      'qualified-alias': multiStringOption(),
      country: stringOption(),
      language: stringOption(),
      'display-name': stringOption(),
      provider: multiStringOption(),
      'provider-model': multiStringOption(),
      'dispatch-mode': multiStringOption(),
      'site-audit-max-pages': stringOption(),
      'site-audit-domain': multiStringOption(),
    },
    run: async (input) => {
      const { createProject } = await import('../commands/project.js')
      const name = requireProject(
        input,
        'project.create',
        'canonry project create <name> [--create-only] [--domain <domain>] [--owned-domain <domain>...] [--owned-url <host/path>...] [--alias <name>...] [--qualified-alias <name>...] [--country <code>] [--language <lang>] [--display-name <name>] [--provider <name>...] [--provider-model provider=model...] [--dispatch-mode provider=sync|batch...] [--site-audit-max-pages <1-50000|full>] [--site-audit-domain <domain>...] [--format json]',
      )
      const domain = getString(input.values, 'domain')
      await createProject(name, {
        createOnly: input.values['create-only'] === true,
        domain: domain ?? name,
        ownedUrlPrefixes: getStringArray(input.values, 'owned-url'),
        ownedDomains: getStringArray(input.values, 'owned-domain') ?? [],
        aliases: getStringArray(input.values, 'alias') ?? [],
        qualifiedAliases: getStringArray(input.values, 'qualified-alias') ?? [],
        country: getString(input.values, 'country') ?? 'US',
        language: getString(input.values, 'language') ?? 'en',
        // As in dashboard setup, a site's brand name comes from its domain ("summit-roofing.com" gives "Summit Roofing").
        displayName: getString(input.values, 'display-name') ?? (domain ? suggestedBrandName(domain) : name),
        providers: getStringArray(input.values, 'provider') ?? [],
        providerModels: parseProviderModelAssignments(getStringArray(input.values, 'provider-model')),
        providerDispatchModes: parseDispatchModeAssignments(getStringArray(input.values, 'dispatch-mode')),
        siteAuditMaxPages: parseSiteAuditMaxPages(getString(input.values, 'site-audit-max-pages'), 'project.create'),
        siteAuditDomains: getStringArray(input.values, 'site-audit-domain'),
        format: input.format,
      })
    },
  },
  {
    path: ['project', 'update'],
    supportsDryRun: true,
    usage: 'canonry project update <name> [--domain <domain>] [--owned-domain <domain>...] [--add-domain <domain>...] [--remove-domain <domain>...] [--owned-url <host/path>...] [--add-owned-url <host/path>...] [--remove-owned-url <host/path>...] [--alias <name>...] [--add-alias <name>...] [--remove-alias <name>...] [--add-qualified-alias <name>...] [--remove-qualified-alias <name>...] [--country <code>] [--language <lang>] [--display-name <name>] [--provider <name>...] [--all-providers] [--provider-model provider=model...] [--clear-provider-model <provider>...] [--dispatch-mode provider=sync|batch...] [--clear-dispatch-mode <provider>...] [--negative-review-max-stars <1-4|default>] [--site-audit-max-pages <1-50000|full>] [--site-audit-domain <domain>...] [--add-site-audit-domain <domain>...] [--remove-site-audit-domain <domain>...] [--competitor-auto-aliases <off|preview|apply>] [--expect-revision <n>] [--lead-event <name>...] [--add-lead-event <name>...] [--remove-lead-event <name>...] [--count-key-events | --no-count-key-events] [--brand-term <term>...] [--add-brand-term <term>...] [--remove-brand-term <term>...] [--marketing-host <host>...] [--add-marketing-host <host>...] [--remove-marketing-host <host>...] [--format json] [--dry-run]',
    help: 'Use --owned-url to replace the list of paths that count as project citations. Use --add-owned-url or --remove-owned-url for individual paths. Repeat each flag for multiple paths.',
    accessFor: ({ values, dryRun }) => dryRun && getString(values, 'competitor-auto-aliases') === 'apply' ? OperationAccesses.stored : OperationAccesses.write,
    options: {
      domain: { type: 'string', short: 'd' },
      'owned-domain': multiStringOption(),
      'owned-url': multiStringOption(),
      'add-domain': multiStringOption(),
      'remove-domain': multiStringOption(),
      'add-owned-url': multiStringOption(),
      'remove-owned-url': multiStringOption(),
      alias: multiStringOption(),
      'add-alias': multiStringOption(),
      'remove-alias': multiStringOption(),
      'add-qualified-alias': multiStringOption(),
      'remove-qualified-alias': multiStringOption(),
      country: stringOption(),
      language: stringOption(),
      'display-name': stringOption(),
      provider: multiStringOption(),
      'all-providers': { type: 'boolean' },
      'provider-model': multiStringOption(),
      'clear-provider-model': multiStringOption(),
      'dispatch-mode': multiStringOption(),
      'clear-dispatch-mode': multiStringOption(),
      'negative-review-max-stars': stringOption(),
      'site-audit-max-pages': stringOption(),
      'site-audit-domain': multiStringOption(),
      'add-site-audit-domain': multiStringOption(),
      'remove-site-audit-domain': multiStringOption(),
      'competitor-auto-aliases': stringOption(),
      'expect-revision': stringOption(),
      'lead-event': multiStringOption(),
      'add-lead-event': multiStringOption(),
      'remove-lead-event': multiStringOption(),
      'count-key-events': { type: 'boolean' },
      'no-count-key-events': { type: 'boolean' },
      'brand-term': multiStringOption(),
      'add-brand-term': multiStringOption(),
      'remove-brand-term': multiStringOption(),
      'marketing-host': multiStringOption(),
      'add-marketing-host': multiStringOption(),
      'remove-marketing-host': multiStringOption(),
    },
    run: async (input) => {
      const { updateProjectSettings } = await import('../commands/project.js')
      const name = requireProject(
        input,
        'project.update',
        'canonry project update <name> [--domain <domain>] [--owned-domain <domain>...] [--add-domain <domain>...] [--remove-domain <domain>...] [--owned-url <host/path>...] [--add-owned-url <host/path>...] [--remove-owned-url <host/path>...] [--alias <name>...] [--add-alias <name>...] [--remove-alias <name>...] [--add-qualified-alias <name>...] [--remove-qualified-alias <name>...] [--country <code>] [--language <lang>] [--display-name <name>] [--provider <name>...] [--all-providers] [--provider-model provider=model...] [--clear-provider-model <provider>...] [--dispatch-mode provider=sync|batch...] [--clear-dispatch-mode <provider>...] [--negative-review-max-stars <1-4|default>] [--site-audit-max-pages <1-50000|full>] [--site-audit-domain <domain>...] [--add-site-audit-domain <domain>...] [--remove-site-audit-domain <domain>...] [--competitor-auto-aliases <off|preview|apply>] [--expect-revision <n>] [--lead-event <name>...] [--add-lead-event <name>...] [--remove-lead-event <name>...] [--count-key-events | --no-count-key-events] [--brand-term <term>...] [--add-brand-term <term>...] [--remove-brand-term <term>...] [--marketing-host <host>...] [--add-marketing-host <host>...] [--remove-marketing-host <host>...] [--format json]',
      )
      const providers = getStringArray(input.values, 'provider')
      const expectedRevisionRaw = getString(input.values, 'expect-revision')
      const expectedConfigRevision = expectedRevisionRaw === undefined ? undefined : Number(expectedRevisionRaw)
      if (expectedConfigRevision !== undefined && (!Number.isInteger(expectedConfigRevision) || expectedConfigRevision < 1)) {
        throw usageError('Error: --expect-revision must be a positive integer')
      }
      const allProviders = getBoolean(input.values, 'all-providers')
      if (allProviders && providers?.length) throw usageError('Error: --all-providers conflicts with --provider')
      const providerModels = parseProviderModelAssignments(getStringArray(input.values, 'provider-model'))
      const clearProviderModels = getStringArray(input.values, 'clear-provider-model') ?? []
      for (const provider of clearProviderModels) {
        if (provider in providerModels) throw usageError(`Error: --provider-model and --clear-provider-model conflict for ${provider}`)
      }
      const dispatchModes = parseDispatchModeAssignments(getStringArray(input.values, 'dispatch-mode'))
      const clearDispatchModes = getStringArray(input.values, 'clear-dispatch-mode') ?? []
      for (const provider of clearDispatchModes) {
        if (provider in dispatchModes) throw usageError(`Error: --dispatch-mode and --clear-dispatch-mode conflict for ${provider}`)
      }
      await updateProjectSettings(name, {
        displayName: getString(input.values, 'display-name'),
        domain: getString(input.values, 'domain'),
        ownedUrlPrefixes: getStringArray(input.values, 'owned-url'),
        ownedDomains: getStringArray(input.values, 'owned-domain'),
        addOwnedDomain: getStringArray(input.values, 'add-domain'),
        removeOwnedDomain: getStringArray(input.values, 'remove-domain'),
        addOwnedUrl: getStringArray(input.values, 'add-owned-url'),
        removeOwnedUrl: getStringArray(input.values, 'remove-owned-url'),
        aliases: getStringArray(input.values, 'alias'),
        addAlias: getStringArray(input.values, 'add-alias'),
        removeAlias: getStringArray(input.values, 'remove-alias'),
        addQualifiedAlias: getStringArray(input.values, 'add-qualified-alias'),
        removeQualifiedAlias: getStringArray(input.values, 'remove-qualified-alias'),
        country: getString(input.values, 'country'),
        language: getString(input.values, 'language'),
        providers: allProviders ? [] : providers,
        providerModels,
        clearProviderModels,
        dispatchModes,
        clearDispatchModes,
        negativeReviewMaxStars: parseNegativeReviewMaxStars(getString(input.values, 'negative-review-max-stars')),
        siteAuditMaxPages: parseSiteAuditMaxPages(getString(input.values, 'site-audit-max-pages'), 'project.update'),
        siteAuditDomains: getStringArray(input.values, 'site-audit-domain'),
        addSiteAuditDomain: getStringArray(input.values, 'add-site-audit-domain'),
        removeSiteAuditDomain: getStringArray(input.values, 'remove-site-audit-domain'),
        competitorAutoAliases: parseCompetitorAutoAliasMode(getString(input.values, 'competitor-auto-aliases')),
        expectedConfigRevision,
        measurement: parseMeasurementFlags(input.values),
        ...(input.dryRun ? { dryRun: true } : {}),
        format: input.format,
      })
    },
  },
  {
    path: ['project', 'list'],
    usage: 'canonry project list [--format json]',
    allowPositionals: false,
    run: async (input) => {
      const { listProjects } = await import('../commands/project.js')
      await listProjects(input.format)
    },
  },
  {
    path: ['project', 'show'],
    usage: 'canonry project show <name> [--format json]',
    run: async (input) => {
      const { showProject } = await import('../commands/project.js')
      const name = requireProject(input, 'project.show', 'canonry project show <name>')
      await showProject(name, input.format)
    },
  },
  {
    path: ['project', 'setup'],
    usage: 'canonry project setup <project> [--format json]',
    access: OperationAccesses.stored,
    help: 'Show first-run setup: the Agent Readiness audit scan and the AI Visibility check, each with its latest run, and the next step the server suggests. Stored reads only: no provider calls or crawls. JSON is the API response.',
    run: async (input) => {
      const { showProjectSetup } = await import('../commands/project-setup.js')
      const name = requireProject(input, 'project.setup', 'canonry project setup <project> [--format json]')
      await showProjectSetup(name, input.format)
    },
  },
  {
    path: ['project', 'delete'],
    usage: 'canonry project delete <name> [--dry-run] [--format json]',
    supportsDryRun: true,
    run: async (input) => {
      const { deleteProject } = await import('../commands/project.js')
      const name = requireProject(input, 'project.delete', 'canonry project delete <name> [--dry-run] [--format json]')
      await deleteProject(name, { dryRun: input.dryRun, format: input.format })
    },
  },
  {
    path: ['project', 'add-location'],
    usage: 'canonry project add-location <name> --label <label> --city <city> --region <region> --country <country> [--format json]',
    options: {
      label: stringOption(),
      city: stringOption(),
      region: stringOption(),
      country: stringOption(),
      timezone: stringOption(),
    },
    run: async (input) => {
      const { addLocation } = await import('../commands/project.js')
      const name = requireProject(
        input,
        'project.add-location',
        'canonry project add-location <name> --label <label> --city <city> --region <region> --country <country> [--format json]',
      )
      const label = getString(input.values, 'label')
      const city = getString(input.values, 'city')
      const region = getString(input.values, 'region')
      const country = getString(input.values, 'country')
      if (!label || !city || !region || !country) {
        throw usageError('Error: --label, --city, --region, and --country are all required', {
          message: 'location label, city, region, and country are required',
          details: {
            command: 'project.add-location',
            usage: 'canonry project add-location <name> --label <label> --city <city> --region <region> --country <country> [--format json]',
            required: ['label', 'city', 'region', 'country'],
          },
        })
      }
      await addLocation(name, {
        label,
        city,
        region,
        country,
        timezone: getString(input.values, 'timezone'),
        format: input.format,
      })
    },
  },
  {
    path: ['project', 'locations'],
    usage: 'canonry project locations <name> [--format json]',
    run: async (input) => {
      const { listLocations } = await import('../commands/project.js')
      const name = requireProject(input, 'project.locations', 'canonry project locations <name> [--format json]')
      await listLocations(name, input.format)
    },
  },
  {
    path: ['project', 'remove-location'],
    usage: 'canonry project remove-location <name> <label> [--format json]',
    run: async (input) => {
      const { removeLocation } = await import('../commands/project.js')
      const name = requireProject(input, 'project.remove-location', 'canonry project remove-location <name> <label> [--format json]')
      const label = requirePositional(input, 1, {
        command: 'project.remove-location',
        usage: 'canonry project remove-location <name> <label> [--format json]',
        message: 'project name and location label are required',
      })
      await removeLocation(name, label, input.format)
    },
  },
  {
    path: ['project', 'set-default-location'],
    usage: 'canonry project set-default-location <name> <label> [--format json]',
    run: async (input) => {
      const { setDefaultLocation } = await import('../commands/project.js')
      const name = requireProject(input, 'project.set-default-location', 'canonry project set-default-location <name> <label> [--format json]')
      const label = requirePositional(input, 1, {
        command: 'project.set-default-location',
        usage: 'canonry project set-default-location <name> <label> [--format json]',
        message: 'project name and location label are required',
      })
      await setDefaultLocation(name, label, input.format)
    },
  },
  {
    path: ['project'],
    usage: 'canonry project <create|update|list|show|setup|delete|add-location|locations|remove-location|set-default-location> [args]',
    run: async (input) => {
      unknownSubcommand(input.positionals[0], {
        command: 'project',
        usage: 'canonry project <create|update|list|show|setup|delete|add-location|locations|remove-location|set-default-location> [args]',
        available: ['create', 'update', 'list', 'show', 'setup', 'delete', 'add-location', 'locations', 'remove-location', 'set-default-location'],
      })
    },
  },
]

/**
 * Parse repeatable provider=sync|batch flags before any API call. The server
 * validates the provider names; the mode is checked here so a typo never
 * reaches it.
 */
export function parseDispatchModeAssignments(assignments: readonly string[] | undefined): ProviderDispatchModesMap {
  const result: ProviderDispatchModesMap = {}
  for (const assignment of assignments ?? []) {
    const separator = assignment.indexOf('=')
    const provider = separator === -1 ? '' : assignment.slice(0, separator).trim()
    const mode = providerDispatchModeSchema.safeParse(separator === -1 ? '' : assignment.slice(separator + 1).trim().toLowerCase())
    if (!provider || !mode.success) throw usageError(`Error: --dispatch-mode must use provider=sync or provider=batch (received ${assignment})`)
    if (provider in result) throw usageError(`Error: duplicate --dispatch-mode assignment for ${provider}`)
    result[provider] = mode.data
  }
  return result
}

/** Parse repeatable provider=model flags before any API call. */
export function parseProviderModelAssignments(assignments: readonly string[] | undefined): Record<string, string> {
  const result: Record<string, string> = {}
  for (const assignment of assignments ?? []) {
    const separator = assignment.indexOf('=')
    const provider = separator === -1 ? '' : assignment.slice(0, separator).trim()
    const model = separator === -1 ? '' : assignment.slice(separator + 1).trim()
    if (!provider || !model) throw usageError(`Error: --provider-model must use provider=model (received ${assignment})`)
    if (provider in result) throw usageError(`Error: duplicate --provider-model assignment for ${provider}`)
    result[provider] = model
  }
  return result
}

/** `1`-`4` sets the threshold, `default` resets it to 3, absent leaves it. */
function parseNegativeReviewMaxStars(raw: string | undefined): number | null | undefined {
  if (raw === undefined) return undefined
  if (raw === 'default') return null
  const parsed = gbpNegativeReviewMaxStarsSchema.safeParse(Number(raw))
  if (!parsed.success) {
    throw usageError('Error: --negative-review-max-stars must be 1, 2, 3, 4, or "default" (3)', {
      message: '--negative-review-max-stars must be 1-4 or "default"',
      details: { command: 'project.update', value: raw },
    })
  }
  return parsed.data
}

/**
 * A whole number from 1 to the hard limit saves an Agent Readiness page budget,
 * `full` saves null (scans cover the full site), absent leaves the stored
 * budget alone. Validated here so a typo never reaches the server.
 */
function parseSiteAuditMaxPages(raw: string | undefined, command: string): number | null | undefined {
  if (raw === undefined) return undefined
  const value = raw.trim()
  if (value.toLowerCase() === 'full') return null
  const parsed = /^\d+$/.test(value) ? siteAuditPageBudgetSchema.safeParse(Number(value)) : undefined
  if (!parsed?.success) {
    throw usageError(`Error: --site-audit-max-pages must be a whole number of pages from 1 to ${SITE_AUDIT_MAX_PAGE_LIMIT}, or "full" for the full site`, {
      message: `--site-audit-max-pages must be 1-${SITE_AUDIT_MAX_PAGE_LIMIT} or "full"`,
      details: { command, option: 'site-audit-max-pages', value: raw },
    })
  }
  return parsed.data
}

/**
 * `off`, `preview` or `apply` sets what answer-derived competitor alias
 * detection does after each sweep; absent leaves the stored mode alone.
 */
function parseCompetitorAutoAliasMode(raw: string | undefined): CompetitorAutoAliasMode | undefined {
  if (raw === undefined) return undefined
  const parsed = competitorAutoAliasModeSchema.safeParse(raw.trim().toLowerCase())
  if (!parsed.success) {
    throw usageError('Error: --competitor-auto-aliases must be off, preview or apply', {
      message: '--competitor-auto-aliases must be off, preview or apply',
      details: { command: 'project.update', option: 'competitor-auto-aliases', value: raw },
    })
  }
  return parsed.data
}

function parseMeasurementFlags(values: CliValues): MeasurementUpdateFlags | undefined {
  const countKeyEvents = getBoolean(values, 'count-key-events')
  const noCountKeyEvents = getBoolean(values, 'no-count-key-events')
  if (countKeyEvents && noCountKeyEvents) {
    throw usageError('Error: use either --count-key-events or --no-count-key-events, not both', {
      message: 'use either --count-key-events or --no-count-key-events, not both',
      details: { command: 'project.update' },
    })
  }
  const result: MeasurementUpdateFlags = {
    countKeyEvents: countKeyEvents ? true : noCountKeyEvents ? false : undefined,
    leadEvents: getStringArray(values, 'lead-event'),
    addLeadEvents: getStringArray(values, 'add-lead-event'),
    removeLeadEvents: getStringArray(values, 'remove-lead-event'),
    brandTerms: getStringArray(values, 'brand-term'),
    addBrandTerms: getStringArray(values, 'add-brand-term'),
    removeBrandTerms: getStringArray(values, 'remove-brand-term'),
    marketingHosts: getStringArray(values, 'marketing-host'),
    addMarketingHosts: getStringArray(values, 'add-marketing-host'),
    removeMarketingHosts: getStringArray(values, 'remove-marketing-host'),
  }
  const touched = [
    result.countKeyEvents,
    result.leadEvents, result.addLeadEvents, result.removeLeadEvents,
    result.brandTerms, result.addBrandTerms, result.removeBrandTerms,
    result.marketingHosts, result.addMarketingHosts, result.removeMarketingHosts,
  ].some(value => value !== undefined)
  return touched ? result : undefined
}
