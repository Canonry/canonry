import { shellQuote, type AgentViewContext, type AgentTurnLimits } from '@canonry/canonry-contracts'
import type { AgentEvent, AgentMessage } from '@earendil-works/pi-agent-core'
import {
  CliError,
  EXIT_SYSTEM_ERROR,
  isMachineFormat,
  type CliFormat,
} from '../cli-error.js'
import { createApiClient } from '../client.js'
import type { SupportedAgentProvider } from '../agent/session.js'
import type { AeroToolProfile } from '../agent/tools.js'

/**
 * Coerce the raw format flag while preserving `jsonl`. `agent ask` streams an
 * SSE event sequence, not a list — there's no meaningful primary collection to
 * stream as newline-delimited records, so `jsonl` routes to the same per-event
 * JSON machine output as `json` rather than silently falling to human text.
 */
function toFormat(raw?: string): CliFormat {
  if (raw === 'json') return 'json'
  if (raw === 'jsonl') return 'jsonl'
  return 'text'
}

export type AgentAskScope = 'all' | 'read-only'
export type AgentAskProfile = AeroToolProfile

export interface AgentAskOptions {
  project: string
  prompt: string
  conversationId?: string
  provider?: SupportedAgentProvider
  modelId?: string
  scope?: AgentAskScope
  profile?: AgentAskProfile
  format?: string
  context?: AgentViewContext
  limits?: AgentTurnLimits
}

/**
 * Thin CLI client for the `/api/v1/projects/:name/agent/prompt` SSE route.
 *
 * Routes through `createApiClient()` so the shared basePath probe + bearer
 * auth + structured `CliError` contract are all in effect. The CLI used to
 * run its own `SessionRegistry` against a local DB; that broke against
 * remote or reverse-proxied servers. Now the session lives on the server
 * and the CLI is a thin stream consumer.
 *
 * Scope defaults to `'all'` (keeps the CLI write-capable, as documented).
 * The dashboard "Copy as CLI" emits `--scope read-only` when the bar is in
 * its default safe mode so a pasted command cannot enable writes the UI
 * turn couldn't perform.
 */
export async function agentAsk(opts: AgentAskOptions): Promise<void> {
  const format = toFormat(opts.format)
  // Both machine formats stream the same per-event JSON; `text` is decorated.
  const isJson = isMachineFormat(format)

  const controller = new AbortController()
  const onSigint = () => controller.abort()
  process.on('SIGINT', onSigint)

  // Why the turn did not finish: the first error the model or the server
  // reported, and the reason Aero gave when it stopped short of completing.
  let failure: string | undefined
  let stopReason: string | undefined
  let toolCalls: number | undefined
  let streamClosed = false

  try {
    const client = createApiClient()
    const res = await client.streamPost(
      `/projects/${encodeURIComponent(opts.project)}/agent/prompt`,
      {
        prompt: opts.prompt,
        ...(opts.conversationId ? { conversationId: opts.conversationId } : {}),
        provider: opts.provider,
        modelId: opts.modelId,
        scope: opts.scope ?? 'all',
        ...(opts.context ? { context: opts.context } : {}),
        ...(opts.limits ? { limits: opts.limits } : {}),
        ...(opts.profile ? { profile: opts.profile } : {}),
      },
      controller.signal,
    )
    if (!res.body) {
      throw new CliError({
        code: 'API_ERROR',
        message: 'Server returned no response body',
        exitCode: EXIT_SYSTEM_ERROR,
      })
    }

    for await (const event of parseSse(res.body)) {
      if (event.type === 'stream_close') streamClosed = true
      renderEvent(event, isJson)
      if (event.type === 'message_end' && event.message.role === 'assistant') {
        const msg = event.message as unknown as { stopReason?: string; errorMessage?: string }
        if (msg.stopReason === 'error' || msg.errorMessage) failure ??= msg.errorMessage || 'the model returned an error'
      } else if (event.type === 'aero_turn_status' && event.status?.reason !== 'completed') {
        stopReason = event.status?.reason ?? 'unknown'
        toolCalls = event.status?.toolCalls
      } else if (event.type === 'error') {
        failure ??= event.message
      }
    }

    const inspect = `Inspect the transcript before retrying: \`canonry agent transcript ${shellQuote(opts.project)}\`.`
    if (!streamClosed) throw new CliError({ code: 'API_ERROR', message: `Connection ended before Aero finished. ${inspect}`, exitCode: EXIT_SYSTEM_ERROR })
    // A turn that streamed and then failed is a failed command: runCli exits 2
    // and telemetry records AGENT_TURN_FAILED, instead of a success that only
    // set process.exitCode.
    if (failure !== undefined || stopReason !== undefined) {
      const cause = failure?.trim().replace(/\.+$/, '') || (stopReason !== undefined ? `Aero stopped (${stopReason})` : 'the model returned an error')
      throw new CliError({
        code: 'AGENT_TURN_FAILED',
        message: `Aero's turn did not finish: ${cause}. ${inspect}`,
        exitCode: EXIT_SYSTEM_ERROR,
        ...(stopReason !== undefined ? { details: { stopReason, ...(toolCalls !== undefined ? { toolCalls } : {}) } } : {}),
      })
    }
  } finally {
    process.off('SIGINT', onSigint)
  }
}

type CliStreamEvent =
  | AgentEvent
  | { type: 'aero_turn_status'; status?: { reason: string; toolCalls: number; modelCalls: number; durationMs: number } }
  | { type: 'stream_open' }
  | { type: 'stream_close' }
  | { type: 'error'; message: string }

async function* parseSse(stream: ReadableStream<Uint8Array>): AsyncGenerator<CliStreamEvent> {
  const reader = stream.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      let boundary = buffer.indexOf('\n\n')
      while (boundary !== -1) {
        const frame = buffer.slice(0, boundary)
        buffer = buffer.slice(boundary + 2)
        for (const line of frame.split('\n')) {
          if (!line.startsWith('data:')) continue
          const payload = line.slice(5).trim()
          if (!payload) continue
          try {
            yield JSON.parse(payload) as CliStreamEvent
          } catch {
            /* ignore malformed frame */
          }
        }
        boundary = buffer.indexOf('\n\n')
      }
    }
  } finally {
    try {
      reader.releaseLock()
    } catch {
      /* best effort */
    }
  }
}

function renderEvent(event: CliStreamEvent, isJson: boolean): void {
  if (isJson) {
    console.log(JSON.stringify(event))
    return
  }

  switch (event.type) {
    case 'tool_execution_start':
      console.log(`\n⟐ ${event.toolName} ${JSON.stringify(event.args)}`)
      break
    case 'tool_execution_end':
      console.log(`  ${event.isError ? '✗' : '✓'} ${event.toolName}`)
      break
    case 'message_end': {
      const message = event.message as AgentMessage
      if (message.role === 'assistant') {
        for (const block of message.content) {
          if (block.type === 'text' && block.text.trim().length > 0) {
            console.log('\n' + block.text)
          }
        }
      }
      break
    }
    // A turn that did not finish (`aero_turn_status` short of completed, or an
    // `error` frame) ends the command with AGENT_TURN_FAILED, which the CLI
    // prints once with the cause; printing it here as well said it twice.
  }
}
