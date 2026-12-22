import type { SourceFile } from 'typescript/ast'
import { API } from 'typescript/sync'
import { afterAll } from 'vitest'

// Register the native handle in the caller's file, even when Vitest reuses
// this module. A hook registered when the module loads only runs once.
export function useSourceParser() {
  const api = new API()
  afterAll(() => api.close())

  return function parseSourceFile(fileName: string, text?: string): SourceFile {
    const lease = text === undefined ? api.createSourceFileFromFile(fileName) : api.createSourceFile(fileName, text)
    try {
      return lease.sourceFile
    } finally {
      lease.dispose()
    }
  }
}
