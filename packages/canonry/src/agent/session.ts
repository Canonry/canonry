import fs from 'node:fs'
import path from 'node:path'
import { Agent } from '@earendil-works/pi-agent-core'
import type { AgentOptions, AgentTool } from '@earendil-works/pi-agent-core'
import type { Model } from '@earendil-works/pi-ai'
import { describeError, missingDependency, type AppError } from '@canonry/canonry-contracts'
import type { DatabaseClient } from '@canonry/canonry-db'
import type { ApiClient } from '../client.js'
import type { CanonryConfig } from '../config.js'
import { resolveAgentReasoning } from '../agent-config.js'
import {
  agentProviderApiKeyEnvVar,
  agentProvidersByPriority,
  coerceAgentProvider,
  getAgentProvider,
  isAgentModelUnchecked,
  refreshAgentModels,
  resolveApiKeyFor,
  resolveModelForProvider,
  validateAgentProviderRegistry,
  type SupportedAgentProvider,
} from './providers.js'
import { resolveAeroSkillDir } from './skill-paths.js'
import { buildSkillDocTools } from './skill-tools.js'
import {
  AeroToolProfiles,
  AeroToolScopes,
  buildAeroStateTools,
  type AeroToolProfile,
  type AeroToolScope,
} from './tools.js'
import {
  AERO_PROMPT_FAMILY,
  AERO_PROMPT_VERSION,
  AeroLlmUsageFeatures,
  recordLlmUsageEvent,
} from './llm-usage.js'
import { splitAeroAnthropicSystemCachePayload } from './prompt-cache.js'
import { configureAeroRuntime, isRunFailureMessage } from './runtime.js'
import { buildAeroViewTool, AERO_RUNTIME_PROMPT } from './view-context.js'
import { createAeroToolUsageHooks } from './tool-usage.js'
import { aeroStreamFn } from './pi-models.js'

export type { SupportedAgentProvider } from './providers.js'
export { AgentProviders, listAgentProviders, coerceAgentProvider } from './providers.js'

let builtinsRegistered = false
function ensureBuiltinsRegistered(): void {
  if (!builtinsRegistered) {
    validateAgentProviderRegistry()
    builtinsRegistered = true
  }
}

export interface AeroSessionOptions {
  projectName: string
  client: ApiClient
  config: CanonryConfig
  /** Explicit pi-ai provider. Default: auto-detect from configured API keys. */
  provider?: SupportedAgentProvider
  /** Explicit model id within the chosen provider. Default: provider's default. */
  modelId?: string
  /** Override system prompt (skips aero skill file load). Useful for tests. */
  systemPromptOverride?: string
  /** Override streamFn — used by tests via pi-ai's faux provider. */
  streamFn?: AgentOptions['streamFn']
  /** Override tool set. Default: `buildAllTools({ client, projectName })` — reads + writes. */
  tools?: AgentTool[]
  /**
   * Tool surface scope. 'all' exposes reads + writes (default). 'read-only'
   * exposes only the read tools — used by the dashboard bar where we don't
   * yet have a confirmation UX for destructive/additive actions.
   */
  toolScope?: AeroToolScope
  /** Optional profile that narrows the tool surface for specific operator workflows. */
  toolProfile?: AeroToolProfile
  /**
   * True when the install manages sweeps. Withholds the tools that start or
   * fill a run, or write a schedule or project config, and makes cancel refuse
   * sweeps, in every scope.
   */
  managedSweeps?: boolean
  /** Seed initial transcript. Used by the registry when rehydrating a persisted session. */
  initialMessages?: import('@earendil-works/pi-agent-core').AgentMessage[]
  /** Optional telemetry context. When present, assistant turn usage is appended to llm_usage_events. */
  db?: DatabaseClient
  projectId?: string
  agentSessionId?: string
}

export { resolveAeroSkillDir } from './skill-paths.js'

/**
 * Compose the system prompt from soul.md (identity/voice) + SKILL.md (task
 * rules). Soul is optional — SKILL.md alone is a valid prompt — but when
 * present it's prepended so identity frames the task instructions.
 */
export function loadAeroSystemPrompt(pkgDir?: string, opts: { extras?: boolean } = {}): string {
  const skillDir = resolveAeroSkillDir(pkgDir)
  const skillBody = fs.readFileSync(path.join(skillDir, 'SKILL.md'), 'utf-8')
  const soulPath = path.join(skillDir, 'soul.md')
  const base = fs.existsSync(soulPath)
    ? `${fs.readFileSync(soulPath, 'utf-8').trimEnd()}\n\n---\n\n${skillBody}`
    : skillBody
  return opts.extras === false ? base + AERO_RUNTIME_PROMPT : appendSystemPromptExtras(base + AERO_RUNTIME_PROMPT)
}

/**
 * Generic system-prompt APPEND seam (OSS-D). Appends `AERO_SYSTEM_PROMPT_APPEND`
 * (inline) and/or the contents of `AERO_SYSTEM_PROMPT_FILE` (a file path) AFTER
 * the base soul+SKILL prompt, separated by a divider. Empty by default, so a
 * default install is byte-identical. Generic: carries no product vocabulary.
 *
 * Lives inside `loadAeroSystemPrompt` so it covers BOTH the one-shot
 * `createAeroSession` default path AND the registry (which builds on
 * `loadAeroSystemPrompt`, then layers the dynamic `<memory>` block AFTER, so the
 * appended rules frame the task and sit before per-session memory). A
 * `systemPromptOverride` (tests / explicit full control) deliberately bypasses
 * this. A missing or unreadable file is skipped, never breaking the agent. The
 * FILE variant exists so a multi-KB prompt is mounted as a file rather than
 * crammed into a single `-e` env arg. Exported for tests.
 */
export function appendSystemPromptExtras(
  base: string,
  env: Record<string, string | undefined> = process.env,
): string {
  const inline = env.AERO_SYSTEM_PROMPT_APPEND?.trim()
  let fileBody = ''
  const filePath = env.AERO_SYSTEM_PROMPT_FILE?.trim()
  if (filePath) {
    try {
      fileBody = fs.readFileSync(filePath, 'utf-8').trim()
    } catch {
      fileBody = ''
    }
  }
  const extras = [inline, fileBody].filter((s): s is string => !!s && s.length > 0)
  if (extras.length === 0) return base
  return `${base.trimEnd()}\n\n---\n\n${extras.join('\n\n')}`
}

function missingProviderMessage(): string {
  const configHints = agentProvidersByPriority().join(', ')
  const envHints = agentProvidersByPriority().map(agentProviderApiKeyEnvVar).join(' / ')
  return (
    `No agent LLM provider configured. Add an API key for one of: ${configHints} in ` +
    `~/.canonry/config.yaml, or export ${envHints}.`
  )
}

/**
 * No agent LLM provider has a key, so Aero cannot take a turn. 422
 * MISSING_DEPENDENCY like the refusal for a pinned provider with no key: the
 * operator adds one, and the CLI exits 1. As a plain Error it reached an
 * agent prompt as a 500 that hid the cause.
 */
export function missingAgentProvider(): AppError {
  return missingDependency(missingProviderMessage(), { reason: 'agent-provider-not-configured' })
}

/**
 * The provider pinned by `agent.provider`, or undefined when unset.
 *
 * Config load rejects an unknown id outright, so coercing again here only
 * covers callers that build a `CanonryConfig` in memory (tests, embedders) and
 * never went through that validation.
 */
export function resolveConfiguredAgentProvider(config: CanonryConfig): SupportedAgentProvider | undefined {
  return coerceAgentProvider(config.agent?.provider)
}

/** What doctor reports about an `agent.provider` pin. */
export interface AgentPinStatus {
  provider: SupportedAgentProvider
  model: string
  configured: boolean
  envVar: string
  modelError: string | null
}

/**
 * The `agent.provider` pin as doctor reports it: the provider and model Aero is
 * held to, whether a key resolves for it, and whether the model id resolves.
 * Null when nothing is pinned. Both failures otherwise surface only when a
 * turn runs, since a pin bypasses the key check auto-detection performs.
 *
 * A keyed OpenRouter pin is checked against the live list, loaded here first
 * (a cached read that fetches at most once an hour), so the answer is the same
 * before and after the first OpenRouter turn.
 */
export async function describeAgentPin(config: CanonryConfig): Promise<AgentPinStatus | null> {
  const provider = resolveConfiguredAgentProvider(config)
  if (!provider) return null
  const configured = Boolean(resolveApiKeyFor(provider, config))
  if (configured) await refreshAgentModels(provider)
  const model = config.agent?.model ?? getAgentProvider(provider).defaultModel
  let modelError: string | null = null
  try {
    resolveAeroModel(provider, model)
  } catch (err) {
    // With no live list (no key, or the catalog could not be read) a
    // well-formed OpenRouter ID is unchecked, not broken.
    if (!isAgentModelUnchecked(provider, model)) modelError = describeError(err)
  }
  return {
    provider,
    model,
    configured,
    envVar: agentProviderApiKeyEnvVar(provider),
    modelError,
  }
}

/** Pick the first configured agent provider — canonry config first, then pi-ai env-var fallback. */
export function detectAgentProvider(config: CanonryConfig): SupportedAgentProvider | undefined {
  for (const provider of agentProvidersByPriority()) {
    if (resolveApiKeyFor(provider, config)) return provider
  }
  return undefined
}

export function resolveAeroModel(
  provider: SupportedAgentProvider,
  modelId?: string,
): Model<never> {
  ensureBuiltinsRegistered()
  return resolveModelForProvider(provider, modelId)
}

/** Resolver used by pi's `getApiKey` callback — `resolveApiKeyFor` handles canonry config and env-var fallback. */
export function buildApiKeyResolver(
  config: CanonryConfig,
): (piAiProvider: string) => string | undefined {
  return (piAiProvider: string) => resolveApiKeyFor(piAiProvider, config)
}

function buildAeroProviderSessionId(opts: AeroSessionOptions): string {
  return `canonry:aero:${opts.agentSessionId ?? opts.projectId ?? opts.projectName}`
}

export function createAeroSession(opts: AeroSessionOptions): Agent {
  const systemPrompt = opts.systemPromptOverride ?? loadAeroSystemPrompt()

  const provider = opts.provider ?? detectAgentProvider(opts.config)
  if (!provider) throw missingAgentProvider()

  const model = resolveAeroModel(provider, opts.modelId)
  const thinkingLevel = resolveAgentReasoning(process.env, opts.config, provider, model.id)

  const toolScope = opts.toolScope ?? AeroToolScopes.all
  const toolProfile = opts.toolProfile ?? AeroToolProfiles.default
  const toolCtx = {
    client: opts.client,
    projectName: opts.projectName,
  }
  // Skill-doc tools ride in both scopes — they're pure reads of bundled
  // assets, no project state involved.
  const stateTools = buildAeroStateTools(toolCtx, { scope: toolScope, profile: toolProfile, managedSweeps: opts.managedSweeps })
  const defaultTools = [...stateTools, ...buildSkillDocTools(), ...(toolProfile === AeroToolProfiles.default ? [buildAeroViewTool({ ...toolCtx, basePath: opts.config.basePath })] : [])]
  const tools = opts.tools ?? defaultTools
  const toolUsageHooks = opts.db
    ? createAeroToolUsageHooks({
        db: opts.db,
        projectId: opts.projectId,
        agentSessionId: opts.agentSessionId,
        metadata: { projectName: opts.projectName },
      })
    : {}

  const agent = new Agent({
    initialState: {
      systemPrompt,
      model,
      thinkingLevel,
      tools,
      ...(opts.initialMessages ? { messages: opts.initialMessages } : {}),
    },
    streamFn: opts.streamFn ?? aeroStreamFn,
    sessionId: buildAeroProviderSessionId(opts),
    onPayload: splitAeroAnthropicSystemCachePayload,
    ...toolUsageHooks,
    getApiKey: buildApiKeyResolver(opts.config),
  })

  configureAeroRuntime(agent, tools, undefined, !opts.tools && toolProfile === AeroToolProfiles.default)

  const telemetryDb = opts.db
  if (telemetryDb) {
    agent.subscribe((event) => {
      if (event.type !== 'turn_end') return
      if (event.message.role !== 'assistant') return
      // A stopped or failed run now ends with a placeholder assistant message
      // (pi-agent-core 0.81+). It made no provider call, so it is not usage; a
      // real provider error is still recorded, as before.
      if (isRunFailureMessage(event.message)) return
      recordLlmUsageEvent({
        db: telemetryDb,
        projectId: opts.projectId,
        agentSessionId: opts.agentSessionId,
        feature: AeroLlmUsageFeatures.turn,
        promptFamily: AERO_PROMPT_FAMILY,
        promptVersion: AERO_PROMPT_VERSION,
        message: event.message,
        metadata: { projectName: opts.projectName, toolCount: agent.state.tools.length },
      })
    })
  }

  return agent
}

/** Exposed so the registry can persist the chosen provider/model without re-running detection. */
export function resolveSessionProviderAndModel(
  config: CanonryConfig,
  opts?: { provider?: SupportedAgentProvider; modelId?: string },
): { provider: SupportedAgentProvider; modelId: string } {
  const pinned = resolveConfiguredAgentProvider(config)
  const provider = opts?.provider ?? pinned ?? detectAgentProvider(config)
  if (!provider) throw missingAgentProvider()
  // `agent.model` belongs to `agent.provider`. Applying it to a provider the
  // caller asked for instead would send one host's slug to another, so it
  // counts only when the pin is what actually won.
  const pinnedModelId = provider === pinned ? config.agent?.model : undefined
  const modelId = opts?.modelId ?? pinnedModelId ?? getAgentProvider(provider).defaultModel
  return { provider, modelId }
}
