import type { ToolAnnotations } from '@modelcontextprotocol/server'
import type { z } from 'zod'
import type { ApiClient } from '../client.js'
import type { CanonryMcpTier } from './toolkits.js'
import { toJsonSchema } from './schema.js'

export type McpToolAccess = 'read' | 'write'

export interface CanonryMcpTool<
  TSchema extends z.ZodTypeAny = z.ZodTypeAny,
  TName extends string = string,
> {
  name: TName
  title: string
  description: string
  access: McpToolAccess
  /** Named capability that can authorize this operation without general write access. */
  requiredScope?: string
  /** Any one of these grants authorizes the operation. */
  anyOfScopes?: readonly string[]
  /** Account discovery and administrator reads can span projects. */
  requiresInstance?: boolean
  /** Internal surface: customer roles/scopes alone never authorize it. */
  requiresOperator?: boolean
  /** Requires an instance-wide named identity and configured OAuth resource. */
  requiresConnectionProfile?: boolean
  tier: CanonryMcpTier
  inputSchema: TSchema
  inputJsonSchema: unknown
  /** Explicit only where the public contract supplies a complete bounded DTO. */
  outputSchema?: z.ZodObject
  annotations: ToolAnnotations
  openApiOperations: string[]
  /**
   * Set only on a deprecated alias: the canonical tool it answers as. Aliases
   * stay callable for existing clients but are left out of guidance and Aero.
   */
  deprecatedAliasOf?: string
  handler: (client: ApiClient, input: z.infer<TSchema>) => Promise<unknown>
}

export const readAnnotations = (openWorldHint?: boolean): ToolAnnotations => ({
  readOnlyHint: true,
  idempotentHint: true,
  destructiveHint: false,
  openWorldHint: Boolean(openWorldHint),
})

export const writeAnnotations = (opts: { idempotentHint: boolean; destructiveHint?: boolean; openWorldHint?: boolean }): ToolAnnotations => ({
  readOnlyHint: false,
  idempotentHint: opts.idempotentHint,
  destructiveHint: Boolean(opts.destructiveHint),
  openWorldHint: opts.openWorldHint ?? true,
})

export function defineTool<TSchema extends z.ZodTypeAny, TName extends string>(
  tool: Omit<CanonryMcpTool<TSchema, TName>, 'inputJsonSchema'>,
): CanonryMcpTool<TSchema, TName> {
  return {
    ...tool,
    inputJsonSchema: toJsonSchema(tool.inputSchema, tool.name),
  }
}
