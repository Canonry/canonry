// Compile outside the checkout so workspace packages cannot hide missing public types.
import { createServer, loadConfig, type CanonryConfig } from '@canonry/canonry'
import { drizzle } from 'drizzle-orm/better-sqlite3'
import { sqliteTable, text } from 'drizzle-orm/sqlite-core'

const config: CanonryConfig = loadConfig()
const projects = sqliteTable('projects', { id: text('id').primaryKey() })
await createServer({ config, db: drizzle(':memory:') })
await createServer({ config, db: drizzle(':memory:', { schema: { projects } }) })
// @ts-expect-error An unresolved database declaration can silently widen to any.
await createServer({ config, db: {} })
