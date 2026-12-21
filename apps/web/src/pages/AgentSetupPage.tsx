import { useEffect, useId, useState } from 'react'
import { Bot, Check, Copy, ExternalLink, Terminal } from 'lucide-react'
import { HostedMcpStatuses, HostedMcpUnavailableReasons, McpTransportStatuses, type HostedMcpUnavailableReason, type McpPluginConnection, type UiAction } from '@canonry/canonry-contracts'

import { getPublicBase, isEmbed, isLoopbackHostname, isPublicDemo, shouldShowDashboardLocalAgentSetup, shouldShowDashboardResourceLinks } from '../api.js'
import { useInitialDashboard } from '../contexts/dashboard-context.js'
import { useAccount } from '../contexts/account-context.js'
import { useHealth } from '../queries/use-health.js'
import { agentSetupRequest } from '../lib/agent-setup-request.js'
import { asyncHandler } from '../lib/async-handler.js'
import { trackUiAction } from '../lib/ui-telemetry.js'
import { Button } from '../components/ui/button.js'
import { WorkspaceTabs } from '../components/shared/WorkspaceTabs.js'
import { ToneBadge } from '../components/shared/ToneBadge.js'
import { CopyBox, Saves, SettingRow, SettingSection } from '../components/shared/SettingRows.js'
import { ConnectionMark } from '../components/settings/ConnectionMark.js'

const MCP_GUIDE = 'https://github.com/Canonry/canonry/blob/main/docs/mcp.md'
const PLUGIN_GUIDE = 'https://github.com/Canonry/canonry/blob/main/docs/plugins.md'
const CHATGPT_GUIDE = 'https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt'
const CLAUDE_GUIDE = 'https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp'
/** The read-only remote plugin in this repository's Codex marketplace; it signs in through the shared gateway. */
const PLUGIN_INSTALL_COMMAND = 'codex plugin marketplace add Canonry/canonry\ncodex plugin add canonry-remote@canonry'

const HOSTED_REQUIREMENTS: Record<HostedMcpUnavailableReason, string> = {
  [HostedMcpUnavailableReasons['public-url-required']]: 'Configure this instance’s public URL before connecting a hosted client.',
  [HostedMcpUnavailableReasons['https-required']]: 'Configure an HTTPS public URL for this instance.',
  [HostedMcpUnavailableReasons['public-host-required']]: 'Use a public HTTPS address that your client can reach. Localhost and private-network addresses do not work for hosted connectors.',
  [HostedMcpUnavailableReasons['public-path-mismatch']]: 'Make the publicUrl path match basePath, and preserve that prefix when the proxy forwards requests for hosted OAuth.',
  [HostedMcpUnavailableReasons['oauth-unavailable']]: 'The sign-in routes are unavailable. Check this instance’s OAuth configuration.',
  [HostedMcpUnavailableReasons['account-required']]: 'Create a named Canonry account on this instance’s server with canonry user create. A shared dashboard password does not provide an OAuth account.',
  [HostedMcpUnavailableReasons['transport-unavailable']]: 'Restore the instance’s HTTP MCP service before connecting a hosted client.',
}

/** The plugin commands as the README's Quick start lists them; a test keeps the two equal. */
const LOCAL_PLUGIN_COMMANDS = [
  { id: 'claude', client: 'Claude Code', command: 'claude plugin marketplace add Canonry/canonry\nclaude plugin install canonry@canonry' },
  { id: 'codex', client: 'Codex', command: 'codex plugin marketplace add Canonry/canonry\ncodex plugin add canonry@canonry' },
] as const
const LOCAL_MCP_COMMAND = 'canonry-mcp'

function CopyText({ label, value, showText = false, secondary = false, action = 'agent_setup.copy' }: { label: string; value: string; showText?: boolean; secondary?: boolean; action?: UiAction }) {
  const id = useId()
  const [copied, setCopied] = useState(false)
  const [copyFailed, setCopyFailed] = useState(false)

  async function copy() {
    try {
      await navigator.clipboard.writeText(value)
      trackUiAction(action)
      setCopied(true)
      setCopyFailed(false)
    } catch {
      setCopied(false)
      setCopyFailed(true)
    }
  }

  return (
    <div className="min-w-0 space-y-3">
      {showText ? <pre className="overflow-x-auto material-base p-3 text-copy-14 text-heading"><code>{value}</code></pre> : null}
      <Button type="button" className="pointer-coarse:min-h-11" variant={secondary ? 'outline' : 'default'} onClick={asyncHandler(copy)}>
        {copied ? <Check className="size-4" aria-hidden="true" /> : <Copy className="size-4" aria-hidden="true" />}
        {label}
      </Button>
      {copied ? <p role="status" className="text-copy-14 text-secondary">Copied.</p> : null}
      {!showText || copyFailed ? (
        <details open={copyFailed || undefined} className="text-label-14 text-secondary">
          <summary className="min-h-11 w-fit cursor-pointer py-3">{copyFailed ? 'Copy unavailable. Select the text below.' : 'Preview text'}</summary>
          <label htmlFor={id} className="sr-only">{label} text</label>
          <textarea id={id} readOnly rows={copyFailed && showText ? 3 : 8} value={value} className="mt-2 w-full rounded-md border border-default bg-bg p-3 text-copy-14 text-heading" />
        </details>
      ) : null}
    </div>
  )
}

/**
 * Connect an agent to this instance. Hosted deployments lead with hosted setup.
 * A dashboard on the computer running Canonry, without ready hosted setup,
 * leads with the README's setup request and plugin commands instead.
 */
export function AgentSetupPage() {
  if (isEmbed() || isPublicDemo()) {
    return (
      <div className="page-container">
        <h1 className="page-title">Agent setup</h1>
        <p className="mt-3 text-copy-14 text-secondary">Open Agent setup in your own Canonry instance to connect your agent.</p>
        {shouldShowDashboardResourceLinks() ? <a className="mt-4 inline-block text-label-14 underline" href={MCP_GUIDE} target="_blank" rel="noopener noreferrer">Read the connection guide</a> : null}
      </div>
    )
  }
  return <AgentConnectionSetup />
}

function AgentConnectionSetup() {
  const initial = useInitialDashboard()
  const { isAdmin } = useAccount()
  const showLocalAgentSetup = shouldShowDashboardLocalAgentSetup()
  const showResourceLinks = shouldShowDashboardResourceLinks()
  const health = useHealth(!initial, initial?.health, true)
  const apiStatus = health.data?.apiStatus
  const mcp = apiStatus?.state === 'ok' ? apiStatus.mcp : undefined
  const hosted = mcp?.status === McpTransportStatuses.available && mcp.hosted?.status === HostedMcpStatuses.ready ? mcp.hosted : undefined
  const requirement = mcp?.hosted?.status === HostedMcpStatuses.unavailable ? mcp.hosted.reason : undefined
  const instanceUrl = `${window.location.origin}${getPublicBase()}`
  let requirementMessage = 'This server has not confirmed a public URL and OAuth sign-in. Ask your administrator to check the connection configuration or update Canonry.'
  if (health.isPending) {
    requirementMessage = 'Checking the instance’s hosted connection settings.'
  } else if (requirement) {
    requirementMessage = isAdmin && showLocalAgentSetup ? HOSTED_REQUIREMENTS[requirement] : 'Ask your Canonry administrator to finish hosted connection setup for this instance.'
  } else if (apiStatus?.state === 'error') {
    requirementMessage = 'The instance’s connection settings could not be checked. Try again after the service is available.'
  } else if (mcp?.status === McpTransportStatuses['not-supported']) {
    requirementMessage = 'This deployment does not provide hosted MCP connections. Ask your administrator for a supported connection.'
  }
  const setupPrompt = hosted ? `Help me connect this existing Canonry instance to ChatGPT or Claude Desktop using its remote MCP URL: ${hosted.url}

Use the client's remote MCP connection flow with OAuth sign-in. For Claude, set the OAuth client option to Register automatically; Claude's published identity is not supported here, and on Team or Enterprise plans an Owner adds custom connectors. Have me sign in to Canonry in the browser and review the requested access before approving it. Keep passwords, API keys, browser sessions, and other credentials out of chat. Do not install software, run local commands, create another instance, or broaden access.

ChatGPT guide: ${CHATGPT_GUIDE}
Claude guide: ${CLAUDE_GUIDE}

After authorization, enable the connection in this conversation. Call canonry_help with intent "status", follow its available tool guidance, and list accessible projects using stored reads only. Confirm the target instance and report whether the read succeeded; an empty list can still mean success. Do not run scans, sweeps, research, live provider checks, or other writes.` : undefined

  // A dashboard open on the computer running Canonry, without ready hosted
  // setup, leads with the agent there: the quickest path. A hosted deployment
  // always leads with hosted setup, ready or needing attention.
  const localFirst = showLocalAgentSetup && !hosted && isLoopbackHostname(window.location.hostname)
  const hostedBadge = (
    <ToneBadge tone={hosted ? 'positive' : requirement || apiStatus?.state === 'error' ? 'caution' : 'neutral'}>
      {hosted ? 'Hosted setup configured' : health.isPending ? 'Checking hosted setup' : requirement ? 'Hosted setup needs attention' : 'Hosted setup not confirmed'}
    </ToneBadge>
  )

  return (
    <div className="page-container">
      <div className="page-header">
        <div className="page-header-left">
          <h1 className="page-title">Agent setup</h1>
          <p className="page-subtitle">{showLocalAgentSetup ? 'Connect Claude Code, Codex, ChatGPT, Claude Desktop, or another agent to this instance.' : 'Connect ChatGPT or Claude Desktop to this instance.'}</p>
        </div>
      </div>

      <div className="max-w-3xl">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-default pb-5">
          <div className="min-w-0">
            <p className="text-copy-14-strong text-heading">Your Canonry instance</p>
            <p className="mt-1 break-all text-copy-14 text-secondary">{instanceUrl}</p>
          </div>
          {localFirst ? null : hostedBadge}
        </div>

        {localFirst ? <LocalAgentSetup instanceUrl={instanceUrl} showResourceLinks={showResourceLinks} open /> : null}

        {hosted && setupPrompt ? (
          hosted.plugin ? (
            <>
              <PluginSetup plugin={hosted.plugin} />
              <details className="border-t border-default py-3 text-label-14">
                <summary className="min-h-11 w-fit cursor-pointer py-3 text-label-14-strong text-heading">Connect directly (Claude and other MCP clients)</summary>
                <DirectConnectionSteps url={hosted.url} setupPrompt={setupPrompt} />
              </details>
            </>
          ) : <DirectConnectionSteps url={hosted.url} setupPrompt={setupPrompt} />
        ) : (
          <section className={localFirst ? 'border-t border-default py-6' : 'py-6'} aria-labelledby="agent-requirements-title">
            <div className="flex flex-wrap items-center gap-3">
              <h2 id="agent-requirements-title" className="text-heading-20 text-heading">{localFirst ? 'Connect ChatGPT or Claude Desktop' : 'Before you connect a hosted client'}</h2>
              {localFirst ? hostedBadge : null}
            </div>
            <p className="mt-2 max-w-prose text-copy-14 text-secondary">
              {requirementMessage}
            </p>
            {showResourceLinks ? <a href={MCP_GUIDE} target="_blank" rel="noopener noreferrer" className="mt-3 inline-flex min-h-11 items-center gap-2 text-label-14 underline">Read the connection guide <ExternalLink className="size-3.5" aria-hidden="true" /></a> : null}
          </section>
        )}

        {showLocalAgentSetup && !localFirst ? <LocalAgentSetup instanceUrl={instanceUrl} showResourceLinks={showResourceLinks} open={false} /> : null}
      </div>
    </div>
  )
}

/** Shared-gateway plugin path; the workspace is this instance's own registration, so the steps are specific to it. */
function PluginSetup({ plugin }: { plugin: McpPluginConnection }) {
  return (
    <section className="py-6" aria-labelledby="agent-plugin-title">
      <h2 id="agent-plugin-title" className="text-heading-20 text-heading">Use the Canonry plugin</h2>
      <p className="mt-2 max-w-prose text-copy-14 text-secondary">For the ChatGPT desktop app and Codex. The plugin opens this workspace with your Canonry sign-in and reads stored results only.</p>
      <ol className="mt-5 space-y-6">
        <li className="space-y-3">
          <h3 className="text-label-14-strong text-heading">1. Install the plugin</h3>
          <p className="max-w-prose text-copy-14 text-secondary">Add the Canonry marketplace, then install Canonry. In Codex, run:</p>
          <CopyText label="Copy plugin install commands" value={PLUGIN_INSTALL_COMMAND} showText secondary />
        </li>
        <li className="space-y-3">
          <h3 className="text-label-14-strong text-heading">2. Enter this workspace</h3>
          <p className="max-w-prose text-copy-14 text-secondary">When Canonry asks which workspace to open, enter:</p>
          <CopyText key={plugin.workspace} label="Copy workspace" value={plugin.workspace} showText secondary />
        </li>
        <li className="space-y-2">
          <h3 className="text-label-14-strong text-heading">3. Sign in and approve access</h3>
          <p className="max-w-prose text-copy-14 text-secondary">Sign in with your Canonry account for this workspace and approve read access. The plugin cannot start sweeps or change settings.</p>
        </li>
      </ol>
    </section>
  )
}

/** The instance's own hosted MCP URL with client OAuth; the only path without a registered gateway. */
function DirectConnectionSteps({ url, setupPrompt }: { url: string; setupPrompt: string }) {
  return (
    <>
      <section className="py-6" aria-labelledby="agent-connect-title">
        <h2 id="agent-connect-title" className="text-heading-20 text-heading">1. Add Canonry to your client</h2>
        <p className="mt-2 mb-4 max-w-prose text-copy-14 text-secondary">Add this URL to your client’s remote connector settings. No local installation is needed.</p>
        <CopyText key={url} label="Copy MCP URL" value={url} showText />
        <div className="mt-4 flex flex-wrap gap-x-5 gap-y-2 text-label-14 text-secondary">
          <a href={CHATGPT_GUIDE} target="_blank" rel="noopener noreferrer" className="underline">ChatGPT setup guide</a>
          <a href={CLAUDE_GUIDE} target="_blank" rel="noopener noreferrer" className="underline">Claude Desktop setup guide</a>
        </div>
        <p className="mt-2 max-w-prose text-copy-14 text-secondary">Choose OAuth. In Claude, set the OAuth client to “Register automatically”. On Claude Team and Enterprise plans, an Owner adds the connector first.</p>
        <div className="mt-4"><CopyText key={setupPrompt} label="Copy setup prompt" value={setupPrompt} secondary /></div>
      </section>

      <section className="border-t border-default py-6" aria-labelledby="agent-authorize-title">
        <h2 id="agent-authorize-title" className="text-heading-20 text-heading">2. Sign in and approve access</h2>
        <p className="mt-2 max-w-prose text-copy-14 text-secondary">Sign in with your Canonry account and review the requested access. After approving it, return to your client and enable the connection for your conversation.</p>
      </section>

      <section className="border-t border-default py-6" aria-labelledby="agent-verify-title">
        <h2 id="agent-verify-title" className="text-heading-20 text-heading">3. Verify the connection</h2>
        <p className="mt-2 mb-4 max-w-prose text-copy-14 text-secondary">Server configuration is ready. Use this prompt to confirm your agent can read your projects without starting work or using provider quota.</p>
        <VerificationPrompt target={url} />
      </section>
    </>
  )
}

function VerificationPrompt({ target, local = false }: { target: string; local?: boolean }) {
  const prompt = `Verify my existing Canonry connection targets ${target}. Call canonry_help with intent "status", follow its available tool guidance, then list accessible projects using stored reads only. Report the instance, connection method, and whether the project read succeeded. An empty project list can still be a successful connection. If the target cannot be confirmed, stop and explain. Do not install anything, change configuration, create projects, run scans, sweeps, research, or live provider checks.`
  return <CopyText key={target} label={local ? 'Copy local verification prompt' : 'Copy verification prompt'} value={prompt} secondary action="agent_setup.verify_copy" />
}

/**
 * An agent on the operator's computer. Open, it leads a dashboard on that
 * computer: the README's setup request, then the README's plugin commands.
 * Collapsed, it follows hosted setup with a connect prompt for this instance
 * and the same commands.
 */
function LocalAgentSetup({ instanceUrl, showResourceLinks, open }: { instanceUrl: string; showResourceLinks: boolean; open: boolean }) {
  const resources = showResourceLinks ? `Official connection guide: ${MCP_GUIDE}
Optional plugin guide for Codex or Claude Code: ${PLUGIN_GUIDE}

` : ''
  const connectPrompt = `Connect my local agent to this existing Canonry instance: ${instanceUrl}

Use an installed Canonry runtime whose private configuration already points to this exact instance. A local plugin or canonry-mcp process does not inherit the browser connection, and shell environment changes do not retarget an already-connected tool. Check the saved API URL before using it.

${resources}Preserve existing client connections, credentials, and access. Do not create another Canonry instance, bootstrap a config, or create projects. Keep secrets and configuration contents out of chat. Ask before changing client configuration or installing software. Reload the client if needed, then verify with stored reads only. Do not run scans, sweeps, research, live provider checks, or other writes.`
  // The README's request targets the operator's default install; the dashboard
  // knows which install is serving it, so the agent is told to stay on that one.
  const setupRequest = `${agentSetupRequest(showResourceLinks)}

This Canonry dashboard is already running at ${instanceUrl}. Work only with the install that serves it. If \`cnry doctor\` reports no config, or you cannot confirm your config belongs to this dashboard, stop and ask me which config folder it uses, then pass that folder as \`CANONRY_CONFIG_DIR\` on every \`cnry\` command. Do not bootstrap, start, or create another install.`
  const tabsId = useId()
  const [client, setClient] = useState('claude')
  const plugin = LOCAL_PLUGIN_COMMANDS.find(option => option.id === client)
  const pluginSteps = (
    <div className="space-y-5">
      <WorkspaceTabs
        id={tabsId} label="Local client" value={client} onChange={setClient}
        options={[['claude', 'Claude Code'], ['codex', 'Codex'], ['other', 'Other MCP clients']]}
        className="flex flex-wrap gap-x-4 border-b border-default"
        tabClassName="border-b-2 py-2 text-button-14 pointer-coarse:min-h-11"
        activeTabClassName="border-strong text-heading"
        inactiveTabClassName="border-transparent text-secondary hover:text-heading"
      />
      <div id={`${tabsId}-panel`} role="tabpanel" aria-labelledby={`${tabsId}-${client}`} className="space-y-3">
        {plugin ? <CopyText key={client} label={`Copy ${plugin.client} commands`} value={plugin.command} showText secondary /> : (
          <>
            <p className="max-w-prose text-copy-14 text-secondary">Add this executable as a stdio MCP server in your client.</p>
            <CopyText label="Copy MCP command" value={LOCAL_MCP_COMMAND} showText secondary />
          </>
        )}
        <p className="max-w-prose text-copy-14 text-secondary">Reload your client and verify the connection. Keep one connection per instance.</p>
      </div>
      {showResourceLinks ? <a href={PLUGIN_GUIDE} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center gap-2 text-label-14 underline">Runtime and plugin instructions <ExternalLink className="size-3.5" aria-hidden="true" /></a> : null}
      <VerificationPrompt target={instanceUrl} local />
    </div>
  )

  if (!open) {
    return (
      <details className="border-t border-default py-3 text-label-14">
        <summary className="min-h-11 w-fit cursor-pointer py-3 text-label-14-strong text-heading">Local plugins and other MCP clients</summary>
        <div className="space-y-6 py-4">
          <div className="space-y-4">
            <p className="max-w-prose text-copy-14 text-secondary">For an agent running on your computer, use a Canonry runtime whose private configuration already points to this instance. The plugin does not inherit your browser connection.</p>
            <CopyText label="Copy local setup prompt" value={connectPrompt} secondary />
          </div>
          {pluginSteps}
        </div>
      </details>
    )
  }
  return (
    <>
      <section className="py-6" aria-labelledby="agent-local-title">
        <h2 id="agent-local-title" className="text-heading-20 text-heading">Set up with your agent</h2>
        <p className="mt-2 mb-4 max-w-prose text-copy-14 text-secondary">Paste this into Claude Code, Codex, or any shell-capable coding agent.</p>
        <CopyText label="Copy setup request" value={setupRequest} />
      </section>
      <section className="border-t border-default py-6" aria-labelledby="agent-local-plugin-title">
        <h2 id="agent-local-plugin-title" className="text-heading-20 text-heading">Or use the plugin</h2>
        <p className="mt-2 mb-5 max-w-prose text-copy-14 text-secondary">The plugin runs the Canonry install on your computer, not your browser session, so that install’s configuration must point to this instance.</p>
        {pluginSteps}
      </section>
    </>
  )
}

function CopyRequestButton({
  label,
  value,
  action = 'agent_setup.copy',
}: {
  label: string
  value: string
  action?: UiAction
}) {
  const id = useId()
  const [copied, setCopied] = useState(false)
  const [copyFailed, setCopyFailed] = useState(false)

  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), 1800)
    return () => clearTimeout(timer)
  }, [copied])

  async function copy() {
    try {
      await navigator.clipboard.writeText(value)
      trackUiAction(action)
      setCopied(true)
      setCopyFailed(false)
    } catch {
      setCopied(false)
      setCopyFailed(true)
    }
  }

  return (
    <div className="contents">
      <button
        type="button"
        onClick={asyncHandler(copy)}
        className="inline-flex h-10 items-center justify-center gap-2 whitespace-nowrap rounded-lg border border-(--line-control) bg-transparent px-4 text-copy-15-strong text-primary transition-colors hover:bg-(--picked) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you)"
      >
        {copied ? <Check className="size-4 text-positive" aria-hidden="true" /> : <Copy className="size-4 text-secondary" aria-hidden="true" />}
        <span>{copied ? 'Copied' : label}</span>
      </button>
      {copyFailed ? (
        <div className="w-full pt-2">
          <label htmlFor={id} className="block text-copy-14 text-secondary">Copy unavailable. Select the text below.</label>
          <textarea
            id={id}
            readOnly
            rows={6}
            value={value}
            className="mt-2 w-full max-w-[640px] rounded-lg border border-(--line-control) bg-bg p-3 text-copy-14 text-primary"
          />
        </div>
      ) : null}
    </div>
  )
}

function AgentRequestFooter({
  setupRequest,
  testRequest,
  links,
}: {
  setupRequest: string
  testRequest: string
  links?: readonly { label: string; href: string }[]
}) {
  return (
    <div className="grid gap-3">
      <p className="max-w-[640px] text-copy-14 text-secondary">
        Or paste the setup request into the agent, and it connects itself. The test request reads your projects and starts nothing
      </p>
      <Saves
        primary={<CopyRequestButton label="Copy setup request" value={setupRequest} action="agent_setup.copy" />}
        cancel={<CopyRequestButton label="Copy test request" value={testRequest} action="agent_setup.verify_copy" />}
        extras={links && links.length > 0 ? links.map(link => (
          <a
            key={link.href}
            href={link.href}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex h-10 items-center justify-center gap-2 whitespace-nowrap rounded-lg border border-(--line-control) bg-transparent px-4 text-copy-15-strong text-primary transition-colors hover:bg-(--picked) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you)"
          >
            {link.label}
          </a>
        )) : undefined}
      />
    </div>
  )
}

function buildTestRequest(target: string): string {
  return `Verify my existing Canonry connection targets ${target}. Call canonry_help with intent "status", follow its available tool guidance, then list accessible projects using stored reads only. Report the instance, connection method, and whether the project read succeeded. An empty project list can still be a successful connection. If the target cannot be confirmed, stop and explain. Do not install anything, change configuration, create projects, run scans, sweeps, research, or live provider checks.`
}

/**
 * Settings > Agents: four connection rows per SET-4 (Claude Code, Codex,
 * ChatGPT or Claude Desktop, Another agent).
 */
export function AgentsSettingsTab({
  openRow,
  onToggleRow,
  registerButtonRef,
}: {
  openRow?: string | null
  onToggleRow?: (id: string, nextOpen: boolean) => void
  registerButtonRef?: (id: string, el: HTMLButtonElement | null) => void
} = {}) {
  const initial = useInitialDashboard()
  const { isAdmin } = useAccount()
  const showLocalAgentSetup = shouldShowDashboardLocalAgentSetup()
  const showResourceLinks = shouldShowDashboardResourceLinks()
  const health = useHealth(!initial, initial?.health, false)
  const apiStatus = health.data?.apiStatus
  const mcp = apiStatus?.state === 'ok' ? apiStatus.mcp : undefined
  const hosted = mcp?.status === McpTransportStatuses.available && mcp.hosted?.status === HostedMcpStatuses.ready ? mcp.hosted : undefined
  const requirement = mcp?.hosted?.status === HostedMcpStatuses.unavailable ? mcp.hosted.reason : undefined
  const instanceUrl = typeof window === 'undefined' ? '' : `${window.location.origin}${getPublicBase()}`

  const [localOpen, setLocalOpen] = useState<string | null>(null)
  const activeRow = openRow !== undefined ? openRow : localOpen
  const handleToggle = (id: string, nextOpen: boolean) => {
    if (openRow === undefined) setLocalOpen(nextOpen ? id : null)
    onToggleRow?.(id, nextOpen)
  }

  let requirementMessage = 'This server has not confirmed a public URL and OAuth sign-in. Ask your administrator to check the connection configuration or update Canonry.'
  if (health.isPending) {
    requirementMessage = 'Checking the instance’s hosted connection settings.'
  } else if (requirement) {
    requirementMessage = isAdmin && showLocalAgentSetup ? HOSTED_REQUIREMENTS[requirement] : 'Ask your Canonry administrator to finish hosted connection setup for this instance.'
  } else if (apiStatus?.state === 'error') {
    requirementMessage = 'The instance’s connection settings could not be checked. Try again after the service is available.'
  } else if (mcp?.status === McpTransportStatuses['not-supported']) {
    requirementMessage = 'This deployment does not provide hosted MCP connections. Ask your administrator for a supported connection.'
  }

  const hostedSetupRequest = hosted ? `Help me connect this existing Canonry instance to ChatGPT or Claude Desktop using its remote MCP URL: ${hosted.url}

Use the client's remote MCP connection flow with OAuth sign-in. For Claude, set the OAuth client option to Register automatically; Claude's published identity is not supported here, and on Team or Enterprise plans an Owner adds custom connectors. Have me sign in to Canonry in the browser and review the requested access before approving it. Keep passwords, API keys, browser sessions, and other credentials out of chat. Do not install software, run local commands, create another instance, or broaden access.

ChatGPT guide: ${CHATGPT_GUIDE}
Claude guide: ${CLAUDE_GUIDE}

After authorization, enable the connection in this conversation. Call canonry_help with intent "status", follow its available tool guidance, and list accessible projects using stored reads only. Confirm the target instance and report whether the read succeeded; an empty list can still mean success. Do not run scans, sweeps, research, live provider checks, or other writes.` : undefined

  const localFirst = showLocalAgentSetup && !hosted && typeof window !== 'undefined' && isLoopbackHostname(window.location.hostname)
  const resources = showResourceLinks ? `Official connection guide: ${MCP_GUIDE}\nOptional plugin guide for Codex or Claude Code: ${PLUGIN_GUIDE}\n\n` : ''
  const connectRequest = `Connect my local agent to this existing Canonry instance: ${instanceUrl}

Use an installed Canonry runtime whose private configuration already points to this exact instance. A local plugin or canonry-mcp process does not inherit the browser connection, and shell environment changes do not retarget an already-connected tool. Check the saved API URL before using it.

${resources}Preserve existing client connections, credentials, and access. Do not create another Canonry instance, bootstrap a config, or create projects. Keep secrets and configuration contents out of chat. Ask before changing client configuration or installing software. Reload the client if needed, then verify with stored reads only. Do not run scans, sweeps, research, live provider checks, or other writes.`

  const localSetupRequest = localFirst
    ? `${agentSetupRequest(showResourceLinks)}\n\nThis Canonry dashboard is already running at ${instanceUrl}. Work only with the install that serves it. If \`cnry doctor\` reports no config, or you cannot confirm your config belongs to this dashboard, stop and ask me which config folder it uses, then pass that folder as \`CANONRY_CONFIG_DIR\` on every \`cnry\` command. Do not bootstrap, start, or create another install.`
    : connectRequest
  const localTestRequest = buildTestRequest(instanceUrl)

  const codexCommands = hosted?.plugin ? PLUGIN_INSTALL_COMMAND.split('\n') : LOCAL_PLUGIN_COMMANDS[1].command.split('\n')
  const claudeCommands = LOCAL_PLUGIN_COMMANDS[0].command.split('\n')

  return (
    <SettingSection>
      {showLocalAgentSetup && (
        <SettingRow
          id="a-code"
          name="Claude Code"
          quiet="Two commands"
          mark={<ConnectionMark id="provider-claude" fallback={Terminal} />}
          open={activeRow === 'a-code'}
          onToggle={next => handleToggle('a-code', next)}
          buttonRef={el => registerButtonRef?.('a-code', el)}
        >
          <p>Run these on the computer where you use Claude Code</p>
          {claudeCommands.map(cmd => (
            <CopyBox key={cmd} value={cmd} onCopy={() => trackUiAction('agent_setup.copy')} />
          ))}
          <AgentRequestFooter setupRequest={localSetupRequest} testRequest={localTestRequest} />
        </SettingRow>
      )}

      {(showLocalAgentSetup || hosted?.plugin) && (
        <SettingRow
          id="a-codex"
          name="Codex"
          quiet="Two commands"
          mark={<ConnectionMark id="provider-openai" fallback={Terminal} />}
          open={activeRow === 'a-codex'}
          onToggle={next => handleToggle('a-codex', next)}
          buttonRef={el => registerButtonRef?.('a-codex', el)}
        >
          <p>Run these on the computer where you use Codex</p>
          {codexCommands.map(cmd => (
            <CopyBox key={cmd} value={cmd} onCopy={() => trackUiAction('agent_setup.copy')} />
          ))}
          {hosted?.plugin?.workspace ? (
            <>
              <p>When Canonry asks which workspace to open, enter:</p>
              <CopyBox value={hosted.plugin.workspace} onCopy={() => trackUiAction('agent_setup.copy')} />
            </>
          ) : null}
          <AgentRequestFooter
            setupRequest={hosted && hostedSetupRequest ? hostedSetupRequest : localSetupRequest}
            testRequest={hosted ? buildTestRequest(hosted.url) : localTestRequest}
          />
        </SettingRow>
      )}

      <SettingRow
        id="a-chat"
        name="ChatGPT or Claude Desktop"
        quiet="Add one address"
        mark={<Bot className="size-5" aria-hidden="true" />}
        open={activeRow === 'a-chat'}
        onToggle={next => handleToggle('a-chat', next)}
        buttonRef={el => registerButtonRef?.('a-chat', el)}
      >
        {hosted && hostedSetupRequest ? (
          <>
            <p>
              Add this address to the app’s connectors, pick OAuth and sign in with your Canonry account. It needs a public https address. In Claude, pick Register automatically
            </p>
            <CopyBox value={hosted.url} onCopy={() => trackUiAction('agent_setup.copy')} />
            <AgentRequestFooter
              setupRequest={hostedSetupRequest}
              testRequest={buildTestRequest(hosted.url)}
              links={[
                { label: 'ChatGPT guide', href: CHATGPT_GUIDE },
                { label: 'Claude guide', href: CLAUDE_GUIDE },
              ]}
            />
          </>
        ) : (
          <>
            <p>{requirementMessage}</p>
            {showResourceLinks ? (
              <div className="flex flex-wrap gap-3">
                <a
                  href={MCP_GUIDE}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex h-10 items-center justify-center gap-2 whitespace-nowrap rounded-lg border border-(--line-control) bg-transparent px-4 text-copy-15-strong text-primary transition-colors hover:bg-(--picked) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you)"
                >
                  Read the connection guide
                  <ExternalLink className="size-3.5" aria-hidden="true" />
                </a>
              </div>
            ) : null}
          </>
        )}
      </SettingRow>

      {showLocalAgentSetup && (
        <SettingRow
          id="a-other"
          name="Another agent"
          quiet="MCP or command line"
          mark={<Terminal className="size-5" aria-hidden="true" />}
          open={activeRow === 'a-other'}
          onToggle={next => handleToggle('a-other', next)}
          buttonRef={el => registerButtonRef?.('a-other', el)}
        >
          <p>Any agent that speaks MCP can start Canonry itself</p>
          <CopyBox value={LOCAL_MCP_COMMAND} onCopy={() => trackUiAction('agent_setup.copy')} />
          <AgentRequestFooter setupRequest={localSetupRequest} testRequest={localTestRequest} />
        </SettingRow>
      )}
    </SettingSection>
  )
}
