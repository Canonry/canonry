import path from 'node:path'
import os from 'node:os'
import type {
  CdpStatusDto,
  ProviderAdapter,
  ProviderConfig,
  ProviderHealthcheckResult,
  TrackedQueryInput,
  RawQueryResult,
  NormalizedQueryResult,
} from '@canonry/canonry-contracts'
import { CDPConnectionManager } from './connection.js'
import { chatgptTarget } from './targets/chatgpt.js'
import { captureElementScreenshot } from './screenshot.js'
import { normalizeResult as cdpNormalizeResult } from './normalize.js'
import { CDPProviderError } from './targets/types.js'
import { cdpChromeLaunchHint, describeError } from '@canonry/canonry-contracts'

// Connection pool keyed by "host:port" — one manager per distinct CDP endpoint.
// Using a map (instead of a single shared singleton) prevents concurrent calls
// targeting different endpoints from silently destroying each other's connection.
const connectionPool = new Map<string, CDPConnectionManager>()

function getConnection(config: ProviderConfig): CDPConnectionManager {
  if (!config.cdpEndpoint) {
    throw new CDPProviderError('CDP_CONNECTION_REFUSED', 'CDP endpoint not configured')
  }

  // Parse endpoint: "ws://host:port" or "host:port" or just "host"
  let host = 'localhost'
  let port = 9222
  const endpoint = config.cdpEndpoint.replace(/^wss?:\/\//, '')
  const parts = endpoint.split(':')
  if (parts.length >= 1 && parts[0]) host = parts[0]
  if (parts.length >= 2 && parts[1]) port = parseInt(parts[1], 10) || 9222

  const key = `${host}:${port}`
  let conn = connectionPool.get(key)
  if (!conn) {
    conn = new CDPConnectionManager(host, port)
    connectionPool.set(key, conn)
  }
  return conn
}

/** Close all pooled CDP connections and release their Chrome tabs on shutdown. */
export async function closeAllCdpConnections(): Promise<void> {
  const managers = [...connectionPool.values()]
  connectionPool.clear()
  await Promise.allSettled(managers.map(mgr => mgr.disconnect()))
}

function getScreenshotDir(): string {
  return path.join(os.homedir(), '.canonry', 'screenshots')
}

// Expose the browser version and actual tab state from the same health probe.
// Other providers keep the generic health contract.
type BrowserHealth = ProviderHealthcheckResult & Partial<Pick<CdpStatusDto, 'version' | 'browserVersion' | 'targets'>>
interface BrowserAdapter extends ProviderAdapter {
  healthcheck(config: ProviderConfig, signal?: AbortSignal): Promise<BrowserHealth>
}

export const cdpChatgptAdapter: BrowserAdapter = {
  name: 'cdp:chatgpt',
  displayName: 'ChatGPT (Browser)',
  mode: 'browser',
  // The browser session's own geolocation decides; the configured location
  // never reaches the request, so a row from this adapter claims no place.
  supportsLocationContext: false,
  modelRegistry: {
    defaultModel: 'chatgpt-web',
    validationPattern: /./,
    validationHint: 'model is detected from the ChatGPT web UI',
    knownModels: [
      { id: 'chatgpt-web', displayName: 'ChatGPT (Web UI)', tier: 'standard' },
    ],
  },

  validateConfig(config: ProviderConfig): ProviderHealthcheckResult {
    if (!config.cdpEndpoint) {
      return {
        ok: false,
        provider: 'cdp:chatgpt',
        message: 'CDP endpoint not configured — run "canonry cdp connect --host <host> --port <port>"',
      }
    }
    return {
      ok: true,
      provider: 'cdp:chatgpt',
      message: `CDP endpoint: ${config.cdpEndpoint}`,
    }
  },

  async healthcheck(config: ProviderConfig, signal?: AbortSignal): Promise<BrowserHealth> {
    try {
      const conn = getConnection(config)
      const health = await conn.healthcheck(signal)
      if (!health.connected) {
        const port = config.cdpEndpoint?.split(':').pop() || '9222'
        return {
          ok: false,
          provider: 'cdp:chatgpt',
          message: `Chrome not reachable at ${config.cdpEndpoint}. ${cdpChromeLaunchHint(port)}`,
        }
      }
      const tab = conn.getTabStatus().find(entry => entry.name === chatgptTarget.name)
      return {
        ok: true,
        provider: 'cdp:chatgpt',
        version: health.version,
        browserVersion: health.browserVersion,
        targets: [{ name: chatgptTarget.name, alive: tab?.alive ?? false, lastUsed: tab?.lastUsed?.toISOString() ?? null }],
        message: `Connected to ${health.browserVersion ?? 'Chrome'} via CDP`,
        model: 'chatgpt-web',
      }
    } catch (err) {
      return {
        ok: false,
        provider: 'cdp:chatgpt',
        message: describeError(err),
      }
    }
  },

  async executeTrackedQuery(input: TrackedQueryInput, config: ProviderConfig): Promise<RawQueryResult> {
    const conn = getConnection(config)
    const target = chatgptTarget

    try {
      // Navigate to a fresh conversation
      const client = await conn.prepareForQuery(target)

      // Submit the query
      await target.submitQuery(client, input.query)

      // Wait for the response to complete
      await target.waitForResponse(client)

      // Extract answer text
      const answerText = await target.extractAnswer(client)

      // Extract citations
      const groundingSources = await target.extractCitations(client)

      // Capture cropped screenshot of the response area
      const screenshotId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
      const screenshotPath = path.join(getScreenshotDir(), `${screenshotId}.png`)
      let capturedScreenshotPath: string | undefined
      try {
        capturedScreenshotPath = await captureElementScreenshot(
          client,
          target.responseSelector,
          screenshotPath,
        )
      } catch {
        // Screenshot failure is non-fatal — we still have the text data
      }

      return {
        provider: 'cdp:chatgpt',
        rawResponse: {
          answerText,
          groundingSources,
          extractedAt: new Date().toISOString(),
          targetUrl: target.newConversationUrl,
        },
        model: 'chatgpt-web',
        groundingSources,
        searchQueries: [input.query],
        // This surface is scraped from the rendered web UI, which exposes no
        // reliable signal for whether a retrieval step ran behind the answer.
        // `searchQueries` here is the query we submitted, not evidence of a
        // search the product performed.
        retrievalStatus: 'unknown' as const,
        retrievalContract: 'native-auto-v1' as const,
        screenshotPath: capturedScreenshotPath,
      }
    } catch (err: unknown) {
      const msg = describeError(err)
      throw new Error(`[provider-cdp] ${msg}`)
    }
  },

  normalizeResult(raw: RawQueryResult): NormalizedQueryResult {
    return cdpNormalizeResult(raw)
  },

  async generateText(): Promise<string> {
    throw new Error('generateText is not supported for browser-based CDP providers')
  },
}
