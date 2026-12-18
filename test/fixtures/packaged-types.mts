// Compile outside the checkout so workspace packages cannot hide missing public types.
import { createGoogleMarketingRuntime, createServer, loadConfig, type CanonryConfig } from '@canonry/canonry'
import { drizzle } from 'drizzle-orm/better-sqlite3'
import { sqliteTable, text } from 'drizzle-orm/sqlite-core'

const config = loadConfig() satisfies CanonryConfig
config.seo?.policy.maxRunCostMicros.toFixed()
// @ts-expect-error The bundled config must retain numeric cost limits.
config.seo?.policy.maxRunCostMicros.toUpperCase()

const projects = sqliteTable('projects', { id: text('id').primaryKey() })
await createServer({ config, db: drizzle(':memory:') })
await createServer({ config, db: drizzle(':memory:', { schema: { projects } }) })
// @ts-expect-error An unresolved database declaration can silently widen to any.
await createServer({ config, db: {} })

const marketing = createGoogleMarketingRuntime({ config, saveConfigPatch: () => undefined })
const { customers } = await marketing.listGoogleAdsCustomers({ id: 'site-1', name: 'Bayside Homes' })
customers[0].customerId.toUpperCase()
// @ts-expect-error Customer IDs must remain strings when the private contracts package is bundled.
customers[0].customerId.toFixed()
