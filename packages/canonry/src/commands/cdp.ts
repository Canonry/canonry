import { loadConfig, saveConfigPatch } from '../config.js'
import { createApiClient } from '../client.js'
import { CliError, exitCodeFor, isMachineFormat, parseCliInput } from '../cli-error.js'
import { cdpChromeLaunchHint, cdpScreenshotRequestSchema, describeError } from '@canonry/canonry-contracts'
import { trackCliConnection } from '../cli-connection-telemetry.js'
import { outcomeFailure } from '../outcome-telemetry.js'
import { printJson } from '../cli-output.js'

function getClient() {
  return createApiClient()
}

/**
 * canonry cdp connect --host <host> --port <port>
 * Saves CDP endpoint to ~/.canonry/config.yaml
 */
export async function cdpConnect(opts: { host?: string; port?: string; format?: string }): Promise<void> {
  const config = loadConfig()
  const host = opts.host ?? 'localhost'
  const port = parseInt(opts.port ?? '9222', 10)

  config.cdp = {
    ...config.cdp,
    host,
    port,
  }
  // The endpoint is saved locally, without the API, so the CLI reports the connection.
  try {
    saveConfigPatch(config)
  } catch (err) {
    trackCliConnection({ integration: 'cdp', action: 'connect', status: 'failed', ...outcomeFailure(err) })
    throw err
  }
  trackCliConnection({ integration: 'cdp', action: 'connect', status: 'succeeded' })

  if (isMachineFormat(opts.format)) {
    printJson({
      host,
      port,
      endpoint: `ws://${host}:${port}`,
      restartRequired: true,
    })
    return
  }

  console.log(`CDP endpoint configured: ws://${host}:${port}`)
  console.log('Restart canonry server for changes to take effect.')
}

/**
 * canonry cdp status
 * Check CDP connection health + tab status
 */
export async function cdpStatus(format?: string): Promise<void> {
  const client = getClient()
  try {
    const status = await client.getCdpStatus()

    if (isMachineFormat(format)) {
      printJson(status)
      return
    }

    if (status.connected) {
      console.log(`CDP connected: ${status.endpoint}`)
      if (status.browserVersion) console.log(`Browser: ${status.browserVersion}`)
      if (status.targets?.length) {
        console.log('\nTargets:')
        for (const t of status.targets) {
          const status_label = t.alive ? '● alive' : '○ idle'
          const lastUsed = t.lastUsed ? ` (last used: ${t.lastUsed})` : ''
          console.log(`  ${t.name}: ${status_label}${lastUsed}`)
        }
      }
    } else {
      console.log(`CDP not connected at ${status.endpoint}`)
      console.log(cdpChromeLaunchHint((status.endpoint ?? '').split(':').pop() || 9222))
    }
  } catch (err) {
    const msg = describeError(err)
    if (msg.includes('501') || msg.includes('not configured')) {
      if (isMachineFormat(format)) {
        printJson({
          connected: false,
          endpoint: '',
          targets: [],
        })
        return
      }
      console.log('CDP not configured. Run: canonry cdp connect --host <host> --port <port>')
    } else {
      // A server that is down stays exit 2, which an agent may retry.
      throw new CliError({
        code: 'CDP_STATUS_FAILED',
        message: `Error checking CDP status: ${msg}`,
        displayMessage: `Error checking CDP status: ${msg}`,
        exitCode: exitCodeFor(err),
      })
    }
  }
}

/**
 * canonry cdp targets
 * Show per-target status + last seen
 */
export async function cdpTargets(format?: string): Promise<void> {
  // Same as status but focused on targets
  await cdpStatus(format)
}

/**
 * canonry cdp screenshot <query> [--targets chatgpt]
 * One-off screenshot across CDP targets
 */
export async function cdpScreenshot(query: string, opts?: { targets?: string; format?: string }): Promise<void> {
  if (!query) {
    throw new CliError({
      code: 'CLI_USAGE_ERROR',
      message: 'query is required',
      displayMessage: 'Error: query is required\nUsage: canonry cdp screenshot "best coffee in NYC"',
      details: {
        command: 'cdp.screenshot',
        usage: 'canonry cdp screenshot "best coffee in NYC"',
      },
    })
  }

  const body = parseCliInput(cdpScreenshotRequestSchema, {
    query, targets: opts?.targets?.split(',').map(target => target.trim()),
  }, 'The browser query', { command: 'cdp.screenshot' })
  const client = getClient()
  try {
    const response = await client.cdpScreenshot(body.query, body.targets)

    if (isMachineFormat(opts?.format)) {
      printJson(response)
      return
    }

    for (const r of response.results) {
      console.log(`\n--- ${r.target} ---`)
      console.log(`Screenshot: ${r.screenshotPath}`)
      if (r.citations.length > 0) {
        console.log('Citations:')
        for (const c of r.citations) {
          console.log(`  ${c.title}: ${c.uri}`)
        }
      } else {
        console.log('No citations found.')
      }
      if (r.answerText) {
        const preview = r.answerText.length > 200 ? r.answerText.slice(0, 200) + '...' : r.answerText
        console.log(`Answer preview: ${preview}`)
      }
    }
  } catch (err) {
    const msg = describeError(err)
    // The command keeps its own code, and the cause keeps its exit code and
    // details: a refusal such as Chrome not being connected stays exit 1 with
    // its reason, and a server that is down or a browser that failed stays
    // exit 2, which an agent may retry.
    const cause = err instanceof CliError ? err : undefined
    throw new CliError({
      code: 'CDP_SCREENSHOT_FAILED',
      message: `CDP screenshot failed: ${msg}`,
      displayMessage: `CDP screenshot failed: ${msg}`,
      exitCode: exitCodeFor(err),
      details: {
        ...cause?.details,
        ...(cause ? { causeCode: cause.code } : {}),
        query,
      },
    })
  }
}
