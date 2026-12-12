import { CheckCategories, CheckScopes, CheckStatuses, shellQuote } from '@canonry/canonry-contracts'
import { checkIndexNowKeyFileForHost, indexNowConfiguredKeyFile, liveIndexNowKeyFileChecker } from '../../indexnow.js'
import type { CheckDefinition, CheckOutput } from '../types.js'

export const INDEXNOW_KEY_FILE_CHECK_ID = 'indexnow.key-file'

const skipped = (code: string, summary: string): CheckOutput => ({ status: CheckStatuses.skipped, code, summary, remediation: null })

/**
 * The key file IndexNow fetches to accept a submission: the saved
 * keyLocation, or `https://<project host>/<key>.txt`. A submission checks the
 * file for each host it sends to; this checks the one the project is
 * configured with, so a missing or changed file shows up before the next
 * submission is refused.
 */
const indexNowKeyFileCheck: CheckDefinition = {
  id: INDEXNOW_KEY_FILE_CHECK_ID,
  category: CheckCategories.integrations,
  scope: CheckScopes.project,
  title: 'IndexNow key file',
  // Fetches the project's website. Like `site.reachability`, a network read
  // runs only when named, so one dropped packet never fails a default run.
  optIn: true,
  run: async (ctx) => {
    if (!ctx.project) return skipped('indexnow.key-file.no-project', 'Project context required.')
    if (!ctx.indexNowKeyStore) return skipped('indexnow.key-file.no-store', 'IndexNow keys are not available on this deployment.')
    const record = ctx.indexNowKeyStore.get(ctx.project.id)
    if (!record) {
      return skipped('indexnow.key-file.not-configured', `No IndexNow key is saved. Save one with \`canonry indexnow set-key ${shellQuote(ctx.project.name)} <key>\`.`)
    }
    const keyFile = indexNowConfiguredKeyFile(ctx.project.canonicalDomain, record)
    if (!keyFile) {
      return skipped('indexnow.key-file.no-domain', `Project domain "${ctx.project.canonicalDomain}" is not a website address.`)
    }
    const { host } = keyFile
    const result = await checkIndexNowKeyFileForHost(host, keyFile.url, record.key, liveIndexNowKeyFileChecker(ctx.allowLoopbackWebhooks ?? false))
    const details = { host, url: result.url, httpStatus: result.httpStatus, problem: result.problem }
    if (result.ok) {
      return { status: CheckStatuses.ok, code: 'indexnow.key-file.ok', summary: result.message, remediation: null, details }
    }
    return {
      status: CheckStatuses.fail,
      code: `indexnow.key-file.${result.problem ?? 'failed'}`,
      summary: `IndexNow will refuse submissions for ${host}: ${result.message}`,
      remediation: `Serve a plain text file at ${result.url} that holds only the saved key, then run \`canonry doctor --project ${shellQuote(ctx.project.name)} --check ${INDEXNOW_KEY_FILE_CHECK_ID}\` again.`,
      details,
    }
  },
}

export const INDEXNOW_CHECKS: readonly CheckDefinition[] = [indexNowKeyFileCheck]
