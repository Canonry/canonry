import { z } from 'zod'
import {
  USERS_READ_SCOPE, WILDCARD_SCOPE,
  agentProvidersResponseDtoSchema, apiKeyListDtoSchema, cdpScreenshotRequestSchema, cdpScreenshotResultDtoSchema, cdpStatusDtoSchema, userInvitationListDtoSchema, userListDtoSchema,
} from '@canonry/canonry-contracts'
import { emptyInputSchema, projectInputSchema } from './schema.js'
import { defineTool, readAnnotations, writeAnnotations } from './tool-definition.js'

// Only a direct, host-approved operator credential may inspect installation
// identities. Project, OAuth and ordinary wildcard access cannot opt in.
const operatorRead = { access: 'read', requiresOperator: true, tier: 'setup', annotations: readAnnotations() } as const

export const operatorTools = [
  defineTool({
    ...operatorRead, name: 'canonry_keys_list', title: 'List API key metadata',
    description: 'Inspect names, prefixes, scopes, project boundaries and revocation dates. Returns no tokens or hashes.',
    inputSchema: emptyInputSchema, outputSchema: apiKeyListDtoSchema,
    openApiOperations: ['GET /api/v1/keys'],
    handler: async client => apiKeyListDtoSchema.parse(await client.listApiKeys()),
  }),
  defineTool({
    ...operatorRead, requiredScope: USERS_READ_SCOPE, name: 'canonry_users_list', title: 'List dashboard accounts',
    description: 'Inspect dashboard identities and roles for this installation.',
    inputSchema: emptyInputSchema, outputSchema: userListDtoSchema,
    openApiOperations: ['GET /api/v1/users'],
    handler: async client => userListDtoSchema.parse(await client.listUsers()),
  }),
  defineTool({
    ...operatorRead, requiredScope: USERS_READ_SCOPE, name: 'canonry_user_invitations', title: 'List dashboard invitations',
    description: 'Inspect invitation addresses, roles and acceptance status. Sends no invitation.',
    inputSchema: emptyInputSchema, outputSchema: userInvitationListDtoSchema,
    openApiOperations: ['GET /api/v1/users/invitations'],
    handler: async client => userInvitationListDtoSchema.parse(await client.listUserInvitations()),
  }),
  defineTool({
    ...operatorRead, tier: 'agent', requiredScope: WILDCARD_SCOPE, name: 'canonry_agent_providers', title: 'List Aero providers',
    description: 'Inspect saved provider availability, credential source and default model for a project. No live checks.',
    inputSchema: projectInputSchema, outputSchema: agentProvidersResponseDtoSchema,
    openApiOperations: ['GET /api/v1/projects/{name}/agent/providers'],
    handler: async (client, { project }) => agentProvidersResponseDtoSchema.parse(await client.listAgentProviders(project)),
  }),
  defineTool({
    ...operatorRead, tier: 'agent', requiredScope: WILDCARD_SCOPE, name: 'canonry_agent_transcript', title: 'Inspect the active Aero transcript',
    description: 'Read the private rolling transcript only at the operator’s explicit request. It may contain internal tool exchanges. Use conversation history for ordinary questions.',
    inputSchema: projectInputSchema.extend({ confirm: z.literal(true) }).strict(),
    openApiOperations: ['GET /api/v1/projects/{name}/agent/transcript'],
    handler: (client, { project }) => client.getAgentTranscript(project),
  }),
  defineTool({
    ...operatorRead, name: 'canonry_cdp_status', title: 'Check browser connection',
    description: 'Check the Chrome connection and ChatGPT tab state. A reachable browser does not establish sign-in.',
    annotations: readAnnotations(true),
    inputSchema: emptyInputSchema, outputSchema: cdpStatusDtoSchema,
    openApiOperations: ['GET /api/v1/cdp/status'],
    handler: client => client.getCdpStatus(),
  }),
  defineTool({
    name: 'canonry_cdp_screenshot', title: 'Run an approved browser query',
    description: 'Send one approved query to ChatGPT in the configured Chrome session. Only ChatGPT is supported. May consume provider quota. Returns answers, citations and screenshot paths.',
    access: 'write', requiresOperator: true, tier: 'setup',
    inputSchema: cdpScreenshotRequestSchema.extend({ confirm: z.literal(true) }),
    outputSchema: cdpScreenshotResultDtoSchema,
    annotations: writeAnnotations({ idempotentHint: false }),
    openApiOperations: ['POST /api/v1/cdp/screenshot'],
    handler: (client, { query, targets }) => client.cdpScreenshot(query, targets),
  }),
] as const
