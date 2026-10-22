import { type AppDatabase, withDatabaseTransaction } from '@weaveoffice/database'

/** Only pass unique users created by the calling integration test. No FK cascade. */
export async function cleanupDatabaseTestUsers(database: AppDatabase, userIds: readonly string[]): Promise<void> {
  if (userIds.length === 0) return
  const placeholders = userIds.map(() => '?').join(', ')
  await withDatabaseTransaction(database, async (connection) => {
    for (const table of ['document_versions', 'document_shares', 'document_members', 'yjs_document_updates', 'yjs_document_snapshots', 'uploaded_files']) {
      await connection.execute(
        `delete child from ${table} child join documents d on d.id = child.document_id
         where d.owner_id in (${placeholders})`, userIds,
      )
    }
    await connection.execute(`delete from documents where owner_id in (${placeholders})`, userIds)
    await connection.execute(`delete from uploaded_files where owner_id in (${placeholders})`, userIds)
    await connection.execute(`delete from document_members where user_id in (${placeholders})`, userIds)
    await connection.execute(`delete from sessions where user_id in (${placeholders})`, userIds)
    await connection.execute(`delete from sys_user where user_name in (${placeholders})`, userIds)
  })
}

/** Join an outer rollback-only fixture. The caller must propagate failures and
 * always roll back its fixture; production transaction semantics are not mocked
 * by the no-FK/concurrency test, which uses real independent connections. */
export function createTransactionalTestDatabase(database: AppDatabase, connection: Awaited<ReturnType<AppDatabase['getConnection']>>): AppDatabase {
  return {
    check: () => database.check(),
    async close() {},
    execute: (sql, values) => connection.execute(sql, values),
    queryRows: (sql, values) => connection.queryRows(sql, values),
    async getConnection() {
      return {
        execute: (sql, values) => connection.execute(sql, values),
        queryRows: (sql, values) => connection.queryRows(sql, values),
        async beginTransaction() {},
        async commit() {},
        async rollback() {},
        release() {},
      }
    },
  }
}
