import type { AppDatabase, DatabaseConnection } from './database.js'

/** Short SQL-only transaction. Never perform object-storage/HTTP work here. */
export async function withDatabaseTransaction<T>(
  database: AppDatabase,
  work: (connection: DatabaseConnection) => Promise<T>,
): Promise<T> {
  const connection = await database.getConnection()
  try {
    await connection.beginTransaction()
    const result = await work(connection)
    await connection.commit()
    return result
  } catch (error) {
    await connection.rollback().catch(() => undefined)
    throw error
  } finally {
    connection.release()
  }
}

/** Existence guard, not authorization. Call within the writer's transaction. */
export async function requireDatabaseUser(
  connection: DatabaseConnection,
  userId: string,
): Promise<void> {
  const rows = await connection.queryRows<{ user_id: string }>(
    'select user_name as user_id from sys_user where user_name = ? and status = 1 for share',
    [userId],
  )
  if (!rows[0]) throw new Error('Referenced user does not exist.')
}

/** All document child writers acquire this parent lock before child/user locks. */
export async function lockActiveDatabaseDocument(
  connection: DatabaseConnection,
  documentId: string,
): Promise<void> {
  const rows = await connection.queryRows<{ status: string }>(
    'select status from documents where id = ? for update',
    [documentId],
  )
  if (rows[0]?.status !== 'active') {
    throw new Error('Referenced document does not exist or is not active.')
  }
}
