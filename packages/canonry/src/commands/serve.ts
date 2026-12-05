import { and, asc, eq, ne } from 'drizzle-orm'

import { getConfigPath, loadConfig, saveConfigPatch } from '../config.js'
import { resolveJourneyKeySecret } from '../journey-secret.js'
import { createClient, migrate, projects, runs } from '@canonry/canonry-db'
import { allowsKeylessFirstRunSetup, createServer, getFirstRunSetupToken, waitForServerRuntimeStartup } from '../server.js'
import { closeWithIdleSweep } from '../server-shutdown.js'
import { trackEvent, setTelemetrySource } from '../telemetry.js'
import { cliRuntimeContext } from '../runtime-context.js'
import { CliError, type CliFormat, isMachineFormat } from '../cli-error.js'
import { repairAiReferralPathsOnStartup, repairNormalizedPathsOnStartup } from '../startup-path-repairs.js'
import { repairSentimentMentionIdentityOnStartup } from '../startup-sentiment-mention-identity.js'
import { getMissingUserSkillsNudge, shouldPrintServeSkillsNudge } from './skills.js'
import { getPrintedUpdateAvailable } from '../update-check.js'
import { detectCanonryAgentPlugin } from '../agent-plugin.js'
import { describeError, RunKinds, RunStatuses, RunTriggers } from '@canonry/canonry-contracts'
import { operatorHttpUrl } from '../operator-url.js'
import { isLoopbackBindHost, resolveServePort } from '../serve-endpoint.js'
import { installAttribution } from '../telemetry-environment.js'
import { reportPreviousServerCrash, trackServerStartFailure, watchServerCrashes } from '../server-crash-telemetry.js'
import { registeredProviderNames } from '../provider-registration.js'
import { printJson } from '../cli-output.js'

/** Read persisted scan state for the startup guidance. */
function readServeOpenState(db: ReturnType<typeof createClient>): {
  projectCount: number
  firstProjectName?: string
  hasSiteAudit: boolean
} {
  try {
    const rows = db.select({
      id: projects.id,
      name: projects.name,
      createdAt: projects.createdAt,
    }).from(projects)
      .orderBy(asc(projects.createdAt), asc(projects.name))
      .all()
    if (rows.length === 0) return { projectCount: 0, hasSiteAudit: false }
    let scanned: Set<string>
    try {
      // Probe runs are excluded for the same reason the scan-history endpoint
      // excludes them: a probe is not a scan the operator asked for, and it
      // leaves nothing for them to read.
      const audits = db.select({
        projectId: runs.projectId,
        status: runs.status,
      }).from(runs)
        .where(and(
          eq(runs.kind, RunKinds['site-audit']),
          ne(runs.trigger, RunTriggers.probe),
        ))
        .all()
      scanned = new Set(
        audits
          .filter(run => run.status === RunStatuses.completed || run.status === RunStatuses.partial)
          .map(run => run.projectId),
      )
    } catch {
      // Without the run list there is no evidence this install is unscanned.
      // Telling an operator who already has results to run their FIRST scan is
      // a worse answer than sending them to the dashboard root.
      return { projectCount: rows.length, firstProjectName: rows[0]?.name, hasSiteAudit: true }
    }
    const firstUnscanned = rows.find(row => !scanned.has(row.id))
    if (firstUnscanned) {
      return { projectCount: rows.length, firstProjectName: firstUnscanned.name, hasSiteAudit: false }
    }
    return { projectCount: rows.length, firstProjectName: rows[0]?.name, hasSiteAudit: true }
  } catch {
    return { projectCount: 0, hasSiteAudit: false }
  }
}

/**
 * First-run banner: an empty install opens setup, and an unscanned project opens
 * its setup tracker, whose first row is the Agent Readiness audit scan. An
 * install with one project frames it as the first setup.
 */
function buildServeOpenLine(input: {
  url: string
  projectCount: number
  firstProjectName?: string
  hasSiteAudit: boolean
  setupToken?: string
}): string {
  // A first-run setup token turns the setup URL into a one-click sign-in
  // (#1176). The token is hex, so it needs no encoding; without one the URL
  // opens the password form as before. A project that already has a site
  // audit opens the dashboard root instead — the token rides on that URL
  // too, so the printed link signs in whenever the server issues one.
  const withToken = (url: string) => input.setupToken
    ? `${url}${url.includes('?') ? '&' : '?'}token=${input.setupToken}`
    : url
  if (input.projectCount === 0) {
    return `Open ${withToken(`${input.url}/setup`)} to set up your first project: a free Agent Readiness audit scan, then AI Visibility.`
  }
  if (!input.hasSiteAudit && input.firstProjectName) {
    const firstRun = input.projectCount === 1 ? '&onboarding=first-run' : ''
    return `Open ${withToken(`${input.url}/setup?project=${encodeURIComponent(input.firstProjectName)}${firstRun}`)} to run its first Agent Readiness audit scan.`
  }
  return `Open ${withToken(input.url)}`
}

export async function serveCommand(format: CliFormat = 'text'): Promise<void> {
  const configPath = getConfigPath()
  const config = loadConfig(configPath)
  const port = resolveServePort(process.env.CANONRY_PORT, config.port)
  const host = process.env.CANONRY_HOST ?? '127.0.0.1'
  config.port = port

  // Create DB client and run migrations
  const db = createClient(config.database)
  try {
    migrate(db)
  } catch (err) {
    trackServerStartFailure(err, 'MIGRATION_FAILED')
    throw err
  }

  // Repair historical paths once per normalization version. Successful
  // passes are recorded in this database; failed passes retry next startup.
  try {
    const result = await repairNormalizedPathsOnStartup(db)
    if (result && result.updated > 0 && format === 'text') {
      console.log(
        `Migrated ${result.updated} GA landing-page row${result.updated === 1 ? '' : 's'} to canonical form.`,
      )
    }
  } catch (err) {
    // Don't block startup on backfill failure — the manual CLI command
    // remains available, and the dashboards remain partially correct
    // via COALESCE for non-fragmented legacy rows.
    const msg = describeError(err)
    process.stderr.write(`warning: normalized-path backfill skipped: ${msg}\n`)
  }

  // Keep a separate completion marker so one failed repair does not rerun
  // the other table's successful pass on every restart.
  try {
    const result = await repairAiReferralPathsOnStartup(db)
    if (result && result.updated > 0 && format === 'text') {
      console.log(
        `Migrated ${result.updated} GA AI referral row${result.updated === 1 ? '' : 's'} to canonical form.`,
      )
    }
  } catch (err) {
    const msg = describeError(err)
    process.stderr.write(`warning: ai-referral-paths backfill skipped: ${msg}\n`)
  }

  // Sentiment verdicts stored before answers recorded their mention identity.
  // A failure keeps the pass pending for the next startup; new verdicts still
  // apply as they are stored.
  try {
    const result = repairSentimentMentionIdentityOnStartup(db)
    if (result && result.updated > 0 && format === 'text') {
      console.log(
        `Applied sentiment identity verdicts to ${result.updated} answer${result.updated === 1 ? '' : 's'}.`,
      )
    }
  } catch (err) {
    const msg = describeError(err)
    process.stderr.write(`warning: sentiment mention identity repair skipped: ${msg}\n`)
  }

  // Create and start server. Pass the bind host so the server can require the
  // root API key for first-run dashboard password setup when exposed off-box.
  // User-global only. Project-local client settings belong to the invoking
  // coding-agent process, not to this long-running API daemon. Keep this as a
  // closure so doctor reflects plugin installs/removals without a server restart.
  const getAgentPluginState = () => detectCanonryAgentPlugin({
    home: process.env.HOME,
    claudeConfigDir: process.env.CLAUDE_CONFIG_DIR,
    codexHome: process.env.CODEX_HOME,
  })
  // The journey key secret is resolved here, against the config read from disk,
  // so a generated secret is saved to that file and stays stable across restarts.
  const journeyKeySecret = resolveJourneyKeySecret(config, process.env, saveConfigPatch)
  // The server writes its config changes back to the file it was loaded from.
  const app = await createServer({ config, configPath, db, host, getAgentPluginState, journeyKeySecret })

  // Set the moment the server is bound and serving. Everything after that point
  // in this `try` is reporting: console output, the skills nudge, telemetry.
  // A throw there used to reach the catch below and `app.close()` a HEALTHY,
  // listening server, turning a cosmetic failure into an outage.
  let listening = false

  try {
    await app.listen({ host, port })

    // Bind succeeded: Ctrl+C must work even if scheduler startup hangs.
    let shuttingDown = false
    const shutdown = (signal: string): void => {
      if (shuttingDown) return
      shuttingDown = true
      if (format === 'text') {
        console.log(`\nReceived ${signal}, stopping server...`)
      }
      closeWithIdleSweep(app).then(() => {
        try {
          db.$client.pragma('optimize')
          db.$client.close()
        } catch {
          // Best-effort clean SQLite close on exit
        }
        process.exit(0)
      }).catch((err) => {
        try {
          db.$client.close()
        } catch {
          // ignore
        }
        console.error('Error during shutdown:', err)
        process.exit(1)
      })
    }
    process.on('SIGTERM', () => shutdown('SIGTERM'))
    process.on('SIGINT', () => shutdown('SIGINT'))

    const url = operatorHttpUrl(host, port)
    if (!isMachineFormat(format)) {
      console.log(`\nCanonry server running at ${url}`)
      console.log(buildServeOpenLine({ url, ...readServeOpenState(db), setupToken: getFirstRunSetupToken(app) ?? undefined }))
      // First-run password setup needs the root API key on every non-loopback
      // bind, and on a loopback bind whose config names another way in.
      if (!allowsKeylessFirstRunSetup(app)) {
        console.log(isLoopbackBindHost(host)
          ? 'This server is configured to be reached through a proxy or external URL (publicUrl, apiUrl, basePath, or CANONRY_TRUST_PROXY), so first-run dashboard password setup requires the root API key (apiKey in config.yaml).'
          : 'This server is not bound to loopback, so first-run dashboard password setup requires the root API key (apiKey in config.yaml).')
      }
      console.log('Press Ctrl+C to stop.\n')
      const nudge = getMissingUserSkillsNudge(process.env.HOME, getAgentPluginState())
      if (shouldPrintServeSkillsNudge(nudge, getPrintedUpdateAvailable())) {
        process.stderr.write(`${nudge.message}\n`)
      }
    }

    await waitForServerRuntimeStartup(app)
    listening = true

    if (isMachineFormat(format)) {
      printJson({
        started: true,
        host,
        port,
        url,
      })
    }

    // Switch the source for the rest of this process — every event emitted
    // while `canonry serve` is running (run.completed, scheduled runs, future
    // dashboard-driven actions) needs to be distinguishable from one-shot
    // CLI events.
    setTelemetrySource('cli-server')

    watchServerCrashes()
    reportPreviousServerCrash()
    const providerNames = registeredProviderNames(config)
    trackEvent('serve.started', {
      providerCount: providerNames.length,
      providers: providerNames,
      ...installAttribution(),
      // Who launched the server: an agent-started install is its own funnel.
      ...cliRuntimeContext(),
    })
  } catch (err) {
    const message = describeError(err)
    if (listening) {
      // Bound and serving already. Report the failure without tearing down a
      // working server; the signal handlers are installed and own its shutdown.
      process.stderr.write(`warning: server started but post-startup reporting failed: ${message}\n`)
      return
    }
    trackServerStartFailure(err)
    try {
      await closeWithIdleSweep(app)
    } catch (closeErr) {
      process.stderr.write(`warning: failed to close server after startup error: ${describeError(closeErr)}\n`)
    }
    throw new CliError({
      code: 'SERVE_START_FAILED',
      message: `Failed to start server: ${message}`,
      displayMessage: `Failed to start server: ${message}`,
      details: {
        host,
        port,
      },
    })
  }
}
