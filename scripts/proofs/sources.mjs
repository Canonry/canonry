import { AsyncLocalStorage } from 'node:async_hooks'
import { resolve } from 'node:path'
import { API } from 'typescript/sync'

// Each native TypeScript API owns a child process. A proof phase has many
// independent readers but needs only one parser. Standalone calls still
// own and close their own process. No trees or results survive a phase.
const parsers = new AsyncLocalStorage()
export function acquireParser() {
  const shared = parsers.getStore()
  const api = shared ?? new API()
  return { api, release() { if (!shared) api.close() } }
}

export async function withProofParser(extract) {
  const { api, release } = acquireParser()
  try {
    return await parsers.run(api, extract, api)
  } finally {
    release()
  }
}

// Parse each file once per translation. Keep the tree only until its last
// rule, including when extraction throws. Preserve registry order for Dafny.
export function* proofSources(rules) {
  const paths = rules.map(rule => resolve(rule.file))
  const last = new Map(paths.map((path, index) => [path, index]))
  const leases = new Map()
  const { api, release } = acquireParser()
  try {
    for (const [index, rule] of rules.entries()) {
      const path = paths[index]
      if (!leases.has(path)) leases.set(path, api.createSourceFileFromFile(path))
      const lease = leases.get(path)
      yield { rule, tree: lease.sourceFile }
      if (last.get(path) === index) {
        leases.delete(path)
        lease.dispose()
      }
    }
  } finally {
    for (const lease of leases.values()) lease.dispose()
    release()
  }
}
