import { sql } from 'drizzle-orm'
import { index, integer, primaryKey, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core'
import type { RunStatus, WebflowSeoProjectSignalsDto, WebflowSnapshotFailure, WebflowSnapshotObservationDto } from '@canonry/canonry-contracts'
import { projects } from './schema.js'

export const webflowSnapshotRuns = sqliteTable('webflow_snapshot_runs', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  siteId: text('site_id').notNull(),
  connectionCreatedAt: text('connection_created_at').notNull(),
  localeId: text('locale_id'),
  host: text('host'),
  resolvedHost: text('resolved_host'),
  full: integer('full', { mode: 'boolean' }).notNull(),
  status: text('status').$type<RunStatus>().notNull(),
  resumeKey: text('resume_key').notNull(),
  leaseOwner: text('lease_owner'),
  leaseUntil: text('lease_until'),
  nextCursor: text('next_cursor'),
  sourceRevision: text('source_revision'),
  catalogComplete: integer('catalog_complete', { mode: 'boolean' }).notNull().default(true),
  total: integer('total'),
  seen: integer('seen').notNull().default(0),
  startedAt: text('started_at').notNull(),
  updatedAt: text('updated_at').notNull(),
  finishedAt: text('finished_at'),
  retryAt: text('retry_at'),
  failure: text('failure').$type<WebflowSnapshotFailure>(),
  projectSignals: text('project_signals', { mode: 'json' }).$type<WebflowSeoProjectSignalsDto>(),
  analysisRevision: text('analysis_revision'),
  analysisSourceChanged: integer('analysis_source_changed', { mode: 'boolean' }).notNull().default(false),
}, table => [
  uniqueIndex('idx_webflow_snapshot_resume').on(table.resumeKey),
  uniqueIndex('idx_webflow_snapshot_active').on(table.projectId).where(sql`${table.status} = 'running'`),
  index('idx_webflow_snapshot_scope').on(table.projectId, table.siteId, table.connectionCreatedAt, table.localeId, table.host, table.startedAt),
])

export const webflowSnapshotObservations = sqliteTable('webflow_snapshot_observations', {
  snapshotId: text('snapshot_id').notNull().references(() => webflowSnapshotRuns.id, { onDelete: 'cascade' }),
  identity: text('identity').notNull(),
  observation: text('observation', { mode: 'json' }).$type<WebflowSnapshotObservationDto>().notNull(),
}, table => [primaryKey({ columns: [table.snapshotId, table.identity] })])
