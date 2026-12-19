import type { SourceFile } from 'typescript/ast'
import { API } from 'typescript/sync'
import { afterAll } from 'vitest'

const api = new API()
afterAll(() => api.close())

/** Syntax scans only need the decoded tree. Release its native copy immediately. */
export function parseSourceFile(fileName: string, text?: string): SourceFile {
  const lease = text === undefined ? api.createSourceFileFromFile(fileName) : api.createSourceFile(fileName, text)
  const tree = lease.sourceFile
  lease.dispose()
  return tree
}
