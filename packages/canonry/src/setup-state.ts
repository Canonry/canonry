import fs from 'node:fs'
import { loadConfigRaw, configExists } from './config.js'
import { registeredProviderNames } from './provider-registration.js'

/**
 * Lightweight snapshot of the user's setup at CLI command time. Lets the
 * receiving end cohort metrics by "configured vs not configured" so we can
 * see where misconfiguration causes friction (e.g. % of users running
 * `canonry run` with no providers configured).
 *
 * Field naming uses snake_case to match the receiving event schema; the
 * receiving end's `event.properties.setup_state` row does not transform
 * keys.
 */
export interface SetupState {
  provider_count: number
  has_keywords: boolean
  project_count: number
  is_first_run: boolean
}

/**
 * Build a `SetupState` snapshot. Reads `~/.canonry/config.yaml` for provider
 * count + first-run state; opens the SQLite DB read-only for project and
 * keyword counts. Failures degrade gracefully — a missing config or
 * uninitialized DB returns the snapshot with the available fields filled in
 * and the rest at safe defaults (`0`, `false`, `is_first_run: true`).
 *
 * Returns `undefined` only when there is no config at all (pre-init), so
 * callers can omit the `setup_state` field rather than emit zeros that
 * misrepresent a brand-new install.
 *
 * The database package loads only when there is a database file to read, so
 * a CLI run without one never imports it.
 */
export async function buildSetupState(): Promise<SetupState | undefined> {
  if (!configExists()) return undefined

  let provider_count = 0
  let has_keywords = false
  let project_count = 0
  let is_first_run = true

  let dbPath: string | undefined
  try {
    const raw = loadConfigRaw()
    if (raw) {
      is_first_run = !raw.anonymousId
      // The server's own registration rule: a Vertex-only Gemini or a CDP
      // browser provider is a provider, and a key-less entry is not.
      provider_count = registeredProviderNames(raw).length
      if (typeof raw.database === 'string' && raw.database.length > 0) {
        dbPath = raw.database
      }
    }
  } catch {
    // Config unparseable — fall through with defaults.
  }

  if (dbPath && fs.existsSync(dbPath)) {
    try {
      const { default: Database } = await import('better-sqlite3')
      const db = new Database(dbPath, { readonly: true, timeout: 0 })
      try {
        // Keep the project count even if a partial migration lacks queries.
        project_count = db.prepare<[], number>('SELECT count(*) FROM projects').pluck().get() ?? 0
        has_keywords = db.prepare('SELECT EXISTS (SELECT 1 FROM queries)').pluck().get() === 1
      } finally {
        db.close()
      }
    } catch {
      // Setup reporting must never block a command on an unavailable or busy database.
    }
  }

  return { provider_count, has_keywords, project_count, is_first_run }
}
