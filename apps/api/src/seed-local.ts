import { randomUUID } from 'node:crypto'

import { hashPassword } from '@weaveoffice/auth'
import { createMySqlDatabase, readDatabaseConfig } from '@weaveoffice/database'

const LOCAL_USER_EMAIL = 'local@weaveoffice.dev'
const LOCAL_DOCUMENT_KEY = 'demo'
const LOCAL_USER_PASSWORD =
  process.env.LOCAL_DEVELOPMENT_PASSWORD?.trim() || 'weaveoffice-local'

async function seedLocalDatabase(): Promise<void> {
  const database = createMySqlDatabase(readDatabaseConfig())
  const connection = await database.getConnection()
  const passwordHash = await hashPassword(LOCAL_USER_PASSWORD)

  try {
    await connection.beginTransaction()
    await connection.execute(
      `insert into users (id, email, display_name, password_hash)
       values (?, ?, ?, ?)
       on duplicate key update display_name = values(display_name),
                               password_hash = values(password_hash),
                               updated_at = utc_timestamp(3)`,
      [randomUUID(), LOCAL_USER_EMAIL, 'Local Developer', passwordHash],
    )
    const users = await connection.queryRows<{ id: string }>(
      'select id from users where email = ?',
      [LOCAL_USER_EMAIL],
    )
    const userId = users[0]?.id

    if (!userId) {
      throw new Error('Failed to create the local development user.')
    }

    await connection.execute(
      `insert into documents (id, owner_id, collaboration_key, title)
       values (?, ?, ?, ?)
       on duplicate key update owner_id = values(owner_id),
                               title = values(title),
                               status = 'active',
                               trashed_at = null,
                               updated_at = utc_timestamp(3)`,
      [randomUUID(), userId, LOCAL_DOCUMENT_KEY, 'WeaveOffice Demo'],
    )
    const documents = await connection.queryRows<{ id: string }>(
      'select id from documents where collaboration_key = ?',
      [LOCAL_DOCUMENT_KEY],
    )
    const documentId = documents[0]?.id

    if (!documentId) {
      throw new Error('Failed to create the local demo document.')
    }

    await connection.execute(
      `insert into document_members (document_id, user_id, role)
       values (?, ?, 'owner')
       on duplicate key update role = 'owner', updated_at = utc_timestamp(3)`,
      [documentId, userId],
    )
    await connection.commit()
    console.log(
      `Local database seed completed: ${LOCAL_USER_EMAIL}, document ${LOCAL_DOCUMENT_KEY}.`,
    )
  } catch (error) {
    try {
      await connection.rollback()
    } catch {
      // Preserve the original seed error.
    }
    throw error
  } finally {
    connection.release()
    await database.close()
  }
}

void seedLocalDatabase().catch((error: unknown) => {
  console.error('Local database seed failed.', error)
  process.exitCode = 1
})
