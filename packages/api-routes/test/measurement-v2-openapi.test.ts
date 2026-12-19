import Fastify from 'fastify'
import { beforeAll, describe, expect, it } from 'vitest'
import { createClient, migrate } from '@canonry/canonry-db'
import { apiRoutes } from '../src/index.js'

interface SpecParameter {
  name?: string
  in?: string
  required?: boolean
  description?: string
  schema?: { type?: string; enum?: string[]; default?: string }
}

interface SpecOperation {
  description?: string
  parameters?: SpecParameter[]
  requestBody?: { content?: Record<string, { schema?: { $ref?: string } }> }
  responses?: Record<string, { content?: Record<string, { schema?: { $ref?: string } }> }>
}

interface Spec {
  components?: { schemas?: Record<string, { properties?: Record<string, unknown>; required?: string[] }> }
  paths: Record<string, Record<string, SpecOperation>>
}

const DRAFT = '/api/v1/projects/{name}/measurement-plan/draft'
const OVERVIEW = '/api/v1/projects/{name}/measurement-overview'
const OVERVIEW_SORTS = [
  'label-asc',
  'label-desc',
  'citationCoverage-asc',
  'citationCoverage-desc',
  'mentionCoverage-asc',
  'mentionCoverage-desc',
]

describe('advanced measurement v2 openapi surface', () => {
  let document: Spec
  beforeAll(async () => {
    const db = createClient(':memory:')
    const app = Fastify()
    try {
      migrate(db)
      app.register(apiRoutes, { db, skipAuth: true })
      const response = await app.inject({ method: 'GET', url: '/api/v1/openapi.json' })
      expect(response.statusCode).toBe(200)
      document = response.json() as Spec
    } finally {
      await app.close()
      db.$client.close()
    }
  })

  it('types every draft action against a contract, not a loose object', () => {
    const cases: Array<[string, string]> = [
      ['create', 'MeasurementDraftCreateRequest'],
      ['import-sitemap', 'MeasurementDraftImportSitemapRequest'],
      ['apply-sitemap-selection', 'MeasurementDraftApplySitemapSelectionRequest'],
      ['upsert-target', 'MeasurementDraftUpsertTargetRequest'],
      ['rename-target', 'MeasurementDraftRenameTargetRequest'],
      ['merge-targets', 'MeasurementDraftMergeTargetsRequest'],
      ['exclude-target', 'MeasurementDraftExcludeTargetRequest'],
      ['rebind-target', 'MeasurementDraftRebindTargetRequest'],
      ['apply-assignments', 'MeasurementDraftApplyAssignmentsRequest'],
      ['preview-assignments', 'MeasurementDraftPreviewAssignmentsRequest'],
      ['replace-assignments', 'MeasurementDraftReplaceAssignmentsRequest'],
      ['remove-assignment', 'MeasurementDraftRemoveAssignmentRequest'],
      ['clear-assignments', 'MeasurementDraftClearAssignmentsRequest'],
      ['classify-assignments', 'MeasurementDraftClassifyAssignmentsRequest'],
      ['upsert-group', 'MeasurementDraftUpsertGroupRequest'],
      ['remove-group', 'MeasurementDraftRemoveGroupRequest'],
      ['preview-group-membership', 'MeasurementDraftPreviewGroupMembershipRequest'],
      ['apply-group-membership', 'MeasurementDraftApplyGroupMembershipRequest'],
      ['upsert-competitor', 'MeasurementDraftUpsertCompetitorRequest'],
      ['remove-competitor', 'MeasurementDraftRemoveCompetitorRequest'],
      ['publish', 'MeasurementDraftPublishRequest'],
    ]
    for (const [action, schemaName] of cases) {
      const operation = document.paths[`${DRAFT}/actions/${action}`]?.post
      expect(operation, `${action} is not documented`).toBeDefined()
      expect(
        operation!.requestBody?.content?.['application/json']?.schema?.$ref,
        `${action} request body`,
      ).toBe(`#/components/schemas/${schemaName}`)
    }
  })

  it('demands the ETag and idempotency guards on a mutation but not on a preview', () => {
    const operation = (action: string) => document.paths[`${DRAFT}/actions/${action}`]?.post
    const headers = (action: string) => (operation(action)?.parameters ?? [])
      .filter(parameter => parameter.in === 'header')
      .map(parameter => `${parameter.name}:${parameter.required === true}`)
      .sort()

    const errorStatuses = (action: string) => Object.keys(operation(action)?.responses ?? {})
      .filter(status => Number(status) >= 400)
      .sort()

    expect(headers('publish')).toEqual(['Idempotency-Key:true', 'If-Match:true'])
    expect(headers('upsert-target')).toEqual(['Idempotency-Key:true', 'If-Match:true'])
    // Creating a draft has no draft ETag yet, but it is still idempotent.
    expect(headers('create')).toEqual(['Idempotency-Key:true'])
    expect(errorStatuses('create')).toEqual(['400', '403', '404', '409'])
    expect(errorStatuses('upsert-target')).toEqual(['400', '403', '404', '409', '412', '428'])
    // Compiling the stored draft writes nothing, so it carries neither guard.
    expect(headers('compile-preview')).toEqual([])
    expect(headers('diff-preview')).toEqual([])
    expect(headers('preview-assignments')).toEqual([])
    expect(headers('preview-group-membership')).toEqual([])
    expect(headers('replace-assignments')).toEqual(['Idempotency-Key:true', 'If-Match:true'])
    expect(headers('apply-group-membership')).toEqual(['Idempotency-Key:true', 'If-Match:true'])
  })

  it('documents the bounded CSV transport and typed preview/apply responses', () => {
    const preview = document.paths[`${DRAFT}/actions/preview-group-membership`]?.post
    const apply = document.paths[`${DRAFT}/actions/apply-group-membership`]?.post

    expect(preview?.responses?.['200']?.content?.['application/json']?.schema?.$ref)
      .toBe('#/components/schemas/MeasurementDraftPreviewGroupMembershipResponse')
    expect(apply?.responses?.['200']?.content?.['application/json']?.schema?.$ref)
      .toBe('#/components/schemas/MeasurementDraftApplyGroupMembershipResponse')
    expect(preview?.responses?.['413']).toBeDefined()
    expect(apply?.responses?.['413']).toBeDefined()
    expect(preview?.responses?.['429']).toBeDefined()
    expect(document.paths[`${DRAFT}/actions/preview-assignments`]?.post?.responses?.['429']).toBeDefined()
  })

  it('types active and revision-detail plan reads as schema v1 or v2', () => {
    const active = JSON.stringify(document.components?.schemas?.MeasurementPlanResponse)
    const detail = JSON.stringify(document.components?.schemas?.MeasurementPlanVersionResponse)

    for (const schema of [active, detail]) {
      expect(schema).toContain('"enum":[1]')
      expect(schema).toContain('"enum":[2]')
    }
  })

  it('publishes the compiled checksum on every contract that reviews or guards content', () => {
    const compile = document.components?.schemas?.MeasurementDraftCompilePreviewResponse
    const publishRequest = document.components?.schemas?.MeasurementDraftPublishRequest
    const publishResponse = document.components?.schemas?.MeasurementPlanV2PublishResponse

    expect(JSON.stringify(compile)).toContain('compiledChecksum')
    expect(publishRequest?.required).toEqual(
      expect.arrayContaining(['expectedActiveRevision', 'expectedCompiledChecksum']),
    )
    expect(JSON.stringify(publishResponse)).toContain('compiledChecksum')
  })

  it('documents atomic Property cleanup and complete group replacement', () => {
    const excludeSchema = document.components?.schemas?.MeasurementDraftExcludeTargetRequest
    const groupSchema = document.components?.schemas?.MeasurementDraftUpsertGroupRequest
    const group = groupSchema?.properties?.group as {
      properties?: Record<string, unknown>
      required?: string[]
    } | undefined

    expect(JSON.stringify(excludeSchema)).toContain('assignments-and-group-memberships')
    expect(excludeSchema?.required).not.toContain('cleanup')
    expect(group?.properties).toHaveProperty('competitors')
    expect(group?.required).not.toContain('competitors')
  })

  it('emits brandPresence and documents sov as its deprecated alias', () => {
    const overview = document.components?.schemas?.MeasurementOverviewResponse
    const metrics = overview?.properties?.metrics as {
      required?: string[]
      properties?: Record<string, { description?: string }>
    } | undefined

    expect(metrics?.required).toEqual(expect.arrayContaining(['brandPresence', 'sov']))
    expect(metrics?.properties?.sov?.description).toMatch(/deprecated/i)
  })

  it('documents the cross-revision run rejection on the overview', () => {
    const overview = document.paths[OVERVIEW]?.get
    const runId = overview?.parameters?.find(parameter => parameter.name === 'runId')

    expect(runId).toMatchObject({ in: 'query' })
    expect(overview?.responses?.['422']).toBeDefined()
    expect(overview?.responses?.['200']?.content?.['application/json']?.schema?.$ref)
      .toBe('#/components/schemas/MeasurementOverviewResponse')
  })

  it('exposes sort-aware snapshot ranking without implying a trend', () => {
    const overview = document.paths[OVERVIEW]?.get
    const sort = overview?.parameters?.find(parameter => parameter.name === 'sort')
    const cursor = overview?.parameters?.find(parameter => parameter.name === 'cursor')

    expect(sort).toMatchObject({
      in: 'query',
      schema: { type: 'string', enum: OVERVIEW_SORTS, default: 'label-asc' },
    })
    expect(sort?.description).toMatch(/unavailable rows form the first bucket/i)
    expect(overview?.description).toMatch(/one revision-pinned run snapshot/i)
    expect(overview?.description).toMatch(/never infers a trend/i)
    expect(overview?.description).toMatch(/across revisions/i)
    expect(cursor?.description).toMatch(/sort-aware/i)
    expect(cursor?.description).toMatch(/pins pagination to.*run/i)
    expect(cursor?.description).toMatch(/same filters/i)
    expect(cursor?.description).toMatch(/legacy label cursor works only when sort is omitted/i)
  })
})
