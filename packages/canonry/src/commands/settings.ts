import { loadConfig, saveConfigPatch, getConfigPath } from '../config.js'
import { createApiClient } from '../client.js'
import { CliError, EXIT_SYSTEM_ERROR, isMachineFormat } from '../cli-error.js'
import { setGoogleAuthConfig } from '../google-config.js'
import { BingOneClickStates, formatDurationSeconds, GOOGLE_SOURCE_NAMES, ProviderConnectionTestStatuses } from '@canonry/canonry-contracts'
import type { BingSettingsSummaryDto, BingSettingsUpdateRequest, ProviderConnectionLastTestDto, ProviderConnectionSettingsDto, ProviderConnectionTestStatus, ProviderSettingsUpdateRequest } from '@canonry/canonry-contracts'
import { printJson } from '../cli-output.js'

function getClient() {
  return createApiClient()
}

export async function setProvider(name: string, opts: ProviderSettingsUpdateRequest & { format?: string }): Promise<void> {
  const client = getClient()
  const { format, ...payload } = opts
  const result = await client.updateProvider(name, payload)

  if (isMachineFormat(format)) {
    printJson(result)
    return
  }

  console.log(`Provider ${result.name} updated successfully.`)
  if (result.model) {
    console.log(`  Model: ${result.model}`)
  }
  if (result.quota) {
    console.log(`  Quota: ${result.quota.maxConcurrency} concurrent · ${result.quota.maxRequestsPerMinute}/min · ${result.quota.maxRequestsPerDay}/day`)
  }
}

function printConnection(connection: ProviderConnectionSettingsDto): void {
  console.log(`${connection.displayName}: ${connection.configured ? 'configured' : 'not configured'}`)
  if (connection.baseUrl) console.log(`  Endpoint: ${connection.baseUrl}`)
  console.log(`  API key: ${connection.apiKeyConfigured ? 'saved' : connection.sharedAccount ? `not saved; uses the account of the SEO connection "${connection.sharedAccount}"` : 'not saved'}`)
  if (connection.effectiveModel) console.log(`  Model: ${connection.effectiveModel}${connection.model ? ' (custom)' : ' (inherited)'}`)
  if (connection.configured && connection.lastTest !== undefined) console.log(`  Last test: ${lastTestLine(connection.name, connection.lastTest)}`)
  if (connection.capabilities.quota) {
    for (const [key, value] of Object.entries(connection.quota.effective)) {
      console.log(`  ${key}: ${value} (${Object.hasOwn(connection.quota.overrides, key) ? 'custom' : 'inherited'})`)
    }
  }
  console.log(`  Used by ${connection.usage.projectCount} projects:`)
  for (const project of connection.usage.projects) console.log(`    ${project.displayName} (${project.name}): ${project.providers.join(', ')} · ${project.sources.join(', ')}`)
  const unknown = connection.usage.unknown
  if (unknown) {
    // An unreadable plan or draft may also use this connection; never count it as unused.
    console.log(`  Usage unknown for ${unknown.projectCount} ${unknown.projectCount === 1 ? 'project' : 'projects'} (saved settings could not be read):`)
    for (const project of unknown.projects) console.log(`    ${project.displayName} (${project.name}): ${project.sources.join(', ')}`)
  }
  for (const use of connection.hostUses) console.log(`  Host use: ${use}`)
  for (const blocker of connection.blockers) console.log(`  Blocked: ${blocker.message}`)
  if (connection.hostManaged.vertex) console.log(`  Vertex AI (host managed): ${connection.hostManaged.vertex.project} · ${connection.hostManaged.vertex.region ?? 'default region'}`)
  if (connection.hostManaged.batch) console.log(`  Batch (host managed): ${JSON.stringify(connection.hostManaged.batch)}`)
  if (connection.hostManaged.pricing) console.log(`  Pricing (host managed): ${JSON.stringify(connection.hostManaged.pricing)}`)
  console.log(`  Revision: ${connection.revision}`)
  console.log(`  Impact revision: ${connection.impactRevision}`)
}

export async function showProviderSettings(name: string, format?: string): Promise<void> {
  const connection = await getClient().getProviderSettings(name)
  if (isMachineFormat(format)) printJson(connection)
  else printConnection(connection)
}

export async function disconnectProvider(name: string, opts: { confirm?: boolean; expectedImpactRevision?: string; format?: string }): Promise<void> {
  const client = getClient()
  const preview = await client.getProviderSettings(name)
  if (!opts.confirm) {
    if (isMachineFormat(opts.format)) printJson(preview)
    else {
      printConnection(preview)
      console.log('\nDisconnect removes the saved connection. Project selections and history are retained; the vendor key is not revoked.')
      console.log(`Run \`canonry settings disconnect-provider ${name} --confirm --if-impact-revision ${preview.impactRevision}\` to disconnect.`)
    }
    return
  }
  const result = await client.disconnectProvider(name, { expectedImpactRevision: opts.expectedImpactRevision ?? preview.impactRevision })
  if (isMachineFormat(opts.format)) printJson(result)
  else if (result.sharedAccount) console.log(`The key saved for ${result.displayName} was removed. AI answers now use the account of the SEO connection "${result.sharedAccount}"; set its aiAnswers to false to stop them.`)
  else console.log(`Provider ${result.displayName} disconnected. Project selections and history were retained.`)
}

export async function showSettings(format?: string): Promise<void> {
  const client = getClient()
  const settings = await client.getSettings()

  if (isMachineFormat(format)) {
    printJson(settings)
    return
  }

  console.log('Provider settings:\n')

  for (const provider of settings.providers) {
    const status = provider.configured ? 'configured' : 'not configured'
    console.log(`  ${provider.name.padEnd(10)} ${status}`)
    if (provider.configured) {
      const modelLabel = provider.model
        ? provider.model
        : provider.defaultModel
          ? `${provider.defaultModel} (default)`
          : '(default)'
      console.log(`    Model:     ${modelLabel}`)
      if (provider.quota) {
        console.log(`    Quota:     ${provider.quota.maxConcurrency} concurrent · ${provider.quota.maxRequestsPerMinute}/min · ${provider.quota.maxRequestsPerDay}/day`)
      }
      const lastTest = settings.providerConnections?.find(connection => connection.name === provider.name)?.lastTest
      if (lastTest !== undefined) console.log(`    Last test: ${lastTestLine(provider.name, lastTest)}`)
    }
  }

  // Search answer services: a key alone runs nothing; projects pick profiles.
  const services = settings.providerCatalog.filter(entry => entry.kind === 'answer-service' && entry.connection === entry.name)
  if (services.length > 0) {
    console.log('\nSearch answer services (run only where a project or request names a profile):\n')
    for (const service of services) {
      const configured = settings.providers.some(provider => provider.name === service.name && provider.configured)
      const keyEnv = (service.settingsFields ?? []).map(field => field.env).filter((env): env is string => Boolean(env))
      console.log(`  ${service.displayName} (${service.name}): ${configured ? 'configured' : 'not configured'}${service.keyCheck === 'saved-not-verified' ? ', key not verified until first use' : ''}${keyEnv.length > 0 ? `, key from ${keyEnv.join(' or ')} at bootstrap` : ''}`)
      for (const profile of service.profiles ?? []) {
        console.log(`    ${profile.route.padEnd(28)} ${profile.workflows.join(', ')}  ${profile.description}`)
      }
    }
  }

  console.log('\nGoogle OAuth:\n')
  console.log(`  ${settings.google.configured ? 'configured' : 'not configured'}`)
  if (!settings.google.configured && settings.google.builtInSources?.length) {
    console.log(`  ${settings.google.builtInSources.map(source => GOOGLE_SOURCE_NAMES[source]).join(' and ')} can sign in without it, read-only, at an https address or http://localhost`)
  }

  console.log('\nBing Webmaster Tools:\n')
  printBingSettings(settings.bing)
}

function printBingSettings(bing: BingSettingsSummaryDto): void {
  console.log(`  Access:       ${bing.configured ? 'configured' : 'no saved API key and no connected project'}`)
  if (!bing.oauth) return // A server older than the sign-in.
  console.log(`  Sign-in:      ${bing.oauth.configured
    ? 'configured'
    : bing.oauth.oneClick === BingOneClickStates.ready
      ? 'built in, read-only'
      : bing.oauth.oneClick === BingOneClickStates['needs-safe-address']
        ? 'built in, once publicUrl is an https address or http://localhost'
        : 'not configured'}`)
  console.log(`  Redirect URI: ${bing.oauth.redirectUri ?? 'unknown; set publicUrl in config.yaml, then restart Canonry'}`)
}

export async function setBing(update: BingSettingsUpdateRequest, format?: string): Promise<void> {
  const result = await getClient().updateBingSettings(update)
  if (isMachineFormat(format)) {
    printJson(result)
    return
  }
  console.log('Bing settings saved.\n')
  printBingSettings(result)
}

export async function reloadProviders(format?: string): Promise<void> {
  const result = await getClient().reloadProviders()
  if (isMachineFormat(format)) {
    printJson(result)
    return
  }
  console.log('Saved provider configuration is now active on the server.')
  for (const provider of result.providers) {
    console.log(`  ${provider.name}: ${provider.configured ? 'configured' : 'not configured'}`)
  }
}

function testStatusLabel(status: ProviderConnectionTestStatus): string {
  switch (status) {
    case ProviderConnectionTestStatuses.connected: return 'connected'
    case ProviderConnectionTestStatuses.failed: return 'failed'
    case ProviderConnectionTestStatuses['not-verified']: return 'saved, not verified'
  }
}

/** The latest test of the active settings, or that none has run since they changed. */
function lastTestLine(name: string, lastTest: ProviderConnectionLastTestDto | null): string {
  if (!lastTest) return `none since these settings changed; run "canonry settings provider test ${name}"`
  const detail = lastTest.status === ProviderConnectionTestStatuses.connected ? '' : ` (${lastTest.message})`
  return `${testStatusLabel(lastTest.status)} at ${lastTest.checkedAt}${detail}`
}

export async function testProvider(name: string, format?: string): Promise<void> {
  const result = await getClient().testProvider(name)
  if (isMachineFormat(format)) {
    printJson(result)
  } else {
    console.log(`${result.displayName}: ${testStatusLabel(result.status)}`)
    if (result.model) console.log(`  Model:   ${result.model}`)
    console.log(`  Result:  ${result.message}`)
    console.log(`  Checked: ${result.checkedAt} (${formatDurationSeconds(result.durationMs / 1000)})`)
  }
  // Decided after the output is printed, so stdout is the same whatever the result.
  if (!result.ok) {
    throw new CliError({
      code: 'PROVIDER_TEST_FAILED',
      message: `${result.displayName} connection test failed: ${result.message}`,
      displayMessage: `Error: the ${result.displayName} connection test failed. Fix the saved key with "canonry settings provider ${result.provider} --api-key <key>" (or the endpoint with --base-url <url>), then test again.`,
      details: { provider: result.provider, status: result.status },
      exitCode: EXIT_SYSTEM_ERROR,
    })
  }
}

type GoogleSettingsTarget = 'local' | 'server'

export async function setGoogleAuth(opts: {
  clientId: string
  clientSecret: string
  target?: GoogleSettingsTarget
  format?: string
}): Promise<void> {
  if (opts.target === 'server') {
    const result = await getClient().updateGoogleSettings({
      clientId: opts.clientId,
      clientSecret: opts.clientSecret,
    })

    if (isMachineFormat(opts.format)) {
      printJson(result)
      return
    }

    console.log('Google OAuth credentials updated on the server.')
    return
  }

  const config = loadConfig()
  setGoogleAuthConfig(config, {
    clientId: opts.clientId,
    clientSecret: opts.clientSecret,
  })
  saveConfigPatch(config)

  if (isMachineFormat(opts.format)) {
    printJson({
      configured: true,
      configPath: getConfigPath(),
      restartRequired: true,
    })
    return
  }

  console.log(`Google OAuth credentials saved to ${getConfigPath()}.`)
  console.log('Restart the local server if it is already running.')
}
