import { pathToFileURL } from 'node:url'

import {
  createObjectStorageCollaborationSnapshotStore,
  migrateLegacyCollaborationSnapshots,
} from '@weaveoffice/collaboration-core'
import {
  createMySqlDatabase,
  migrateDatabase,
  readDatabaseConfig,
} from '@weaveoffice/database'
import {
  createS3ObjectStorage,
  readOptionalObjectStorageConfig,
} from '@weaveoffice/object-storage'

const FINALIZE_SNAPSHOT_MIGRATION =
  '0005_finalize_collaboration_snapshot_objects.sql'

export async function runApplicationMigrations(): Promise<void> {
  const database = createMySqlDatabase(readDatabaseConfig())
  let objectStorage: ReturnType<typeof createS3ObjectStorage> | undefined

  try {
    await migrateDatabase(database, {
      async beforeApply({ connection, version }) {
        if (version !== FINALIZE_SNAPSHOT_MIGRATION) return

        const config = readOptionalObjectStorageConfig()
        if (!config) {
          throw new Error(
            'Object storage must be enabled before migrating collaboration snapshots.',
          )
        }

        objectStorage ??= createS3ObjectStorage(config)
        await objectStorage.check()
        const migrated = await migrateLegacyCollaborationSnapshots(
          connection,
          createObjectStorageCollaborationSnapshotStore(objectStorage),
        )
        console.log(
          `Migrated ${migrated} collaboration snapshot(s) to object storage.`,
        )
      },
    })
    console.log('Database migrations completed successfully.')
  } finally {
    await objectStorage?.close()
    await database.close()
  }
}

const entryPath = process.argv[1]
if (entryPath && import.meta.url === pathToFileURL(entryPath).href) {
  void runApplicationMigrations().catch((error: unknown) => {
    console.error('Database migration failed.', error)
    process.exitCode = 1
  })
}
