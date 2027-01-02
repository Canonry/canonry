import * as database from '@canonry/canonry-db'
import { vi } from 'vitest'

// init and bootstrap normally exit with the process. In a reused worker,
// release their actual connections before deleting the installation.
export function captureCommandDatabases() {
  const clients = vi.spyOn(database, 'createClient')
  return () => {
    const opened = clients.mock.results.slice()
    clients.mockRestore()
    for (const result of opened) {
      if (result.type === 'return' && result.value.$client.open) result.value.$client.close()
    }
  }
}
