import type Database from 'better-sqlite3'
import { drizzle } from 'drizzle-orm/better-sqlite3'
import { expectTypeOf } from 'vitest'
import type { DatabaseClient } from '../src/client.js'
import * as schema from '../src/schema.js'

// createServer accepts an existing connection with or without Drizzle relations.
declare const sqlite: Database.Database
expectTypeOf(drizzle(sqlite)).toExtend<DatabaseClient>()
expectTypeOf(drizzle(sqlite, { schema })).toExtend<DatabaseClient>()
