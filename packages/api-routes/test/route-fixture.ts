import { afterAll, beforeEach } from 'vitest'
import type { DatabaseClient } from '@canonry/canonry-db'

/**
 * Seed once in beforeAll. Only use for sequential, single-connection routes.
 * Keep independent fixtures for commit visibility, workers or per-host state.
 * Reset mutable callbacks and mocks in the suite, outside the SQLite rollback.
 */
export function useSharedRouteFixture(
  fixture: () => { app: { close(): Promise<void> }; db: DatabaseClient },
): void {
  beforeEach(() => {
    const { $client } = fixture().db
    $client.exec('SAVEPOINT route_fixture')
    return () => {
      $client.exec('ROLLBACK TO route_fixture; RELEASE route_fixture')
    }
  })

  afterAll(async () => {
    const { app, db } = fixture()
    try {
      await app.close()
    } finally {
      db.$client.close()
    }
  })
}
