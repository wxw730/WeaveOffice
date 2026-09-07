import {
  createPool,
  type ExecuteValues,
  type Pool,
  type PoolConnection,
  type ResultSetHeader,
  type RowDataPacket,
} from 'mysql2/promise'

import type { DatabaseConfig } from './config.js'

export interface StatementResult {
  affectedRows: number
  insertId: number
}

export interface DatabaseExecutor {
  execute(sql: string, values?: readonly ExecuteValues[]): Promise<StatementResult>
  queryRows<Row extends object>(
    sql: string,
    values?: readonly ExecuteValues[],
  ): Promise<Row[]>
}

export interface DatabaseConnection extends DatabaseExecutor {
  beginTransaction(): Promise<void>
  commit(): Promise<void>
  release(): void
  rollback(): Promise<void>
}

export interface AppDatabase extends DatabaseExecutor {
  check(): Promise<void>
  close(): Promise<void>
  getConnection(): Promise<DatabaseConnection>
}

type MySqlExecutor = Pool | PoolConnection

async function queryRows<Row extends object>(
  executor: MySqlExecutor,
  sql: string,
  values: readonly ExecuteValues[] = [],
): Promise<Row[]> {
  const [rows] = await executor.execute<RowDataPacket[]>(sql, [...values])
  return rows as unknown as Row[]
}

async function executeStatement(
  executor: MySqlExecutor,
  sql: string,
  values: readonly ExecuteValues[] = [],
): Promise<StatementResult> {
  const [result] = await executor.execute<ResultSetHeader>(sql, [...values])
  return {
    affectedRows: result.affectedRows,
    insertId: result.insertId,
  }
}

function wrapConnection(connection: PoolConnection): DatabaseConnection {
  return {
    beginTransaction: () => connection.beginTransaction(),
    commit: () => connection.commit(),
    execute: (sql, values) => executeStatement(connection, sql, values),
    queryRows: (sql, values) => queryRows(connection, sql, values),
    release: () => connection.release(),
    rollback: () => connection.rollback(),
  }
}

export function createMySqlDatabase(config: DatabaseConfig): AppDatabase {
  const pool = createPool({
    bigNumberStrings: true,
    charset: 'utf8mb4',
    connectionLimit: config.maxConnections,
    database: config.database,
    enableKeepAlive: true,
    host: config.host,
    password: config.password,
    port: config.port,
    queueLimit: 0,
    supportBigNumbers: true,
    timezone: 'Z',
    user: config.user,
    waitForConnections: true,
  })

  return {
    async check() {
      await queryRows(pool, 'select 1 as healthy')
    },
    async close() {
      await pool.end()
    },
    execute: (sql, values) => executeStatement(pool, sql, values),
    async getConnection() {
      return wrapConnection(await pool.getConnection())
    },
    queryRows: (sql, values) => queryRows(pool, sql, values),
  }
}
