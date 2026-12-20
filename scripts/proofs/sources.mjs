import { resolve } from 'node:path'
import { API } from 'typescript/sync'

// Parse each file once per translation. Keep the tree only until its last
// rule, including when extraction throws. Preserve registry order for Dafny.
export function* proofSources(rules) {
  const paths = rules.map(rule => resolve(rule.file))
  const last = new Map(paths.map((path, index) => [path, index]))
  const leases = new Map()
  const api = new API()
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
    api.close()
  }
}
