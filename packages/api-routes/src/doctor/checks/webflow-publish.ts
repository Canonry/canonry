import { CheckCategories, CheckScopes, CheckStatuses, shellQuote } from '@canonry/canonry-contracts'
import { WebflowApiError } from '@canonry/canonry-integration-webflow'
import { probeWebflowConnection } from '../../webflow.js'
import type { CheckDefinition } from '../types.js'

const DAY_MS = 24 * 60 * 60 * 1000
const TOKEN_WARNING_DAYS = 300

export const WEBFLOW_PUBLISH_CHECKS: readonly CheckDefinition[] = [
  {
    id: 'webflow.publish.connection',
    category: CheckCategories.auth,
    scope: CheckScopes.project,
    title: 'Webflow publishing connection',
    run: async (ctx) => {
      const { project, webflowConnectionStore: store } = ctx
      if (!project || !store) {
        return {
          status: CheckStatuses.skipped,
          code: 'webflow.publish.store-unavailable',
          summary: 'Webflow publishing connections are unavailable in this context.',
        }
      }

      const projectArg = shellQuote(project.name)
      const reconnect = `Run \`canonry webflow connect ${projectArg} --site-id <id> --token-stdin\` with a new site token.`
      try {
        const connection = store.get(project.name)
        if (!connection || connection.projectId !== project.id) {
          return {
            status: CheckStatuses.skipped,
            code: 'webflow.publish.not-connected',
            summary: 'This project has no Webflow publishing connection.',
          }
        }

        // A live probe would count as activity and could erase the warning.
        const lastUsed = Math.max(...[connection.lastReadAt, connection.lastWriteAt, connection.createdAt]
          .map(value => value == null ? Number.NaN : Date.parse(value))
          .filter(Number.isFinite))
        const inactiveDays = Math.floor((Date.now() - lastUsed) / DAY_MS)
        if (Number.isFinite(lastUsed) && inactiveDays >= TOKEN_WARNING_DAYS) {
          return {
            status: CheckStatuses.warn,
            code: 'webflow.publish.token-inactive',
            summary: `Canonry last used this Webflow token ${inactiveDays} days ago. Webflow site tokens expire after 365 days of inactivity.`,
            remediation: `Run \`canonry webflow status ${projectArg}\` to verify the token. Reconnect if Webflow rejects it.`,
            details: { lastUsedAt: new Date(lastUsed).toISOString(), inactiveDays },
          }
        }

        await probeWebflowConnection(connection)
        store.markRead(project.name, connection, new Date().toISOString())
        return {
          status: CheckStatuses.ok,
          code: 'webflow.publish.connection-ok',
          summary: 'Webflow site and CMS collection reads succeeded.',
        }
      } catch (error) {
        if (error instanceof WebflowApiError) {
          if (error.kind === 'auth') {
            return {
              status: CheckStatuses.fail,
              code: 'webflow.publish.auth',
              summary: 'Webflow rejected the stored site token.',
              remediation: reconnect,
            }
          }
          if (error.kind === 'scope') {
            return {
              status: CheckStatuses.fail,
              code: 'webflow.publish.scope',
              summary: 'The stored Webflow token cannot read the site or its CMS collection list.',
              remediation: `Grant Sites and CMS read access to the new token. ${reconnect}`,
            }
          }
        }
        return {
          status: CheckStatuses.warn,
          code: 'webflow.publish.verification-unavailable',
          summary: 'The Webflow publishing connection could not be verified.',
          remediation: `Run \`canonry webflow status ${projectArg}\` to recheck the connection.`,
        }
      }
    },
  },
]
