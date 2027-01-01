import type { DatabaseClient } from '@canonry/canonry-db'
import { trafficVerificationManifests } from '@canonry/canonry-db'
import type { TrafficVerificationManifest } from '@canonry/canonry-contracts'

/** Stores the manifest once. Its id names its content, so a later copy is the same. */
export function saveVerificationManifest(db: Pick<DatabaseClient, 'insert'>, manifest: TrafficVerificationManifest): void {
  db.insert(trafficVerificationManifests).values({ id: manifest.id, manifestJson: manifest }).onConflictDoNothing().run()
}
