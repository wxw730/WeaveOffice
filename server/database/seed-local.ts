import { readDatabaseConfig } from '../config/database-config.js'
import { hashPassword } from '../auth/password.js'
import { createPostgresDatabase } from './database.js'

const LOCAL_USER_EMAIL = 'local@weaveoffice.dev'
const LOCAL_DOCUMENT_KEY = 'demo'
const LOCAL_USER_PASSWORD =
  process.env.LOCAL_DEVELOPMENT_PASSWORD?.trim() || 'weaveoffice-local'

async function seedLocalDatabase(): Promise<void> {
  const database = createPostgresDatabase(readDatabaseConfig())
  const client = await database.pool.connect()
  const passwordHash = await hashPassword(LOCAL_USER_PASSWORD)

  try {
    await client.query('begin')
    const userResult = await client.query<{ id: string }>(
      `insert into users (email, display_name, password_hash)
       values ($1, $2, $3)
       on conflict (email)
       do update set display_name = excluded.display_name,
                     password_hash = excluded.password_hash,
                     updated_at = now()
       returning id`,
      [LOCAL_USER_EMAIL, 'Local Developer', passwordHash],
    )
    const userId = userResult.rows[0]?.id

    if (!userId) {
      throw new Error('Failed to create the local development user.')
    }

    const documentResult = await client.query<{ id: string }>(
      `insert into documents (owner_id, collaboration_key, title)
       values ($1, $2, $3)
       on conflict (collaboration_key)
       do update set owner_id = excluded.owner_id,
                     title = excluded.title,
                     status = 'active',
                     trashed_at = null,
                     updated_at = now()
       returning id`,
      [userId, LOCAL_DOCUMENT_KEY, 'WeaveOffice Demo'],
    )
    const documentId = documentResult.rows[0]?.id

    if (!documentId) {
      throw new Error('Failed to create the local demo document.')
    }

    await client.query(
      `insert into document_members (document_id, user_id, role)
       values ($1, $2, 'owner')
       on conflict (document_id, user_id)
       do update set role = 'owner', updated_at = now()`,
      [documentId, userId],
    )
    await client.query('commit')
    console.log(
      `Local database seed completed: ${LOCAL_USER_EMAIL}, document ${LOCAL_DOCUMENT_KEY}.`,
    )
  } catch (error) {
    try {
      await client.query('rollback')
    } catch {
      // Preserve the original seed error.
    }
    throw error
  } finally {
    client.release()
    await database.close()
  }
}

void seedLocalDatabase().catch((error: unknown) => {
  console.error('Local database seed failed.', error)
  process.exitCode = 1
})
