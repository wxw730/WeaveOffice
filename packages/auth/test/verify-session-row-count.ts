import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { createConnection, type ExecuteValues, type RowDataPacket, type ResultSetHeader } from 'mysql2/promise'
import {
  createMySqlAuthenticationService,
  hashSessionToken,
} from '../src/index.js'
import { readDatabaseConfig, type AppDatabase } from '@weaveoffice/database'

// Local MySQL regression only: all writes target connection-local temporary
// tables. Do not use this fixture on GreatDB installations without temp tables.
const config = readDatabaseConfig()
let checks = 0

for (const changedRowsOnly of [false, true]) {
  const connection = await createConnection({
    host: config.host, port: config.port, database: config.database,
    user: config.user, password: config.password,
    charset: 'utf8mb4', timezone: 'Z',
    bigNumberStrings: true, supportBigNumbers: true,
    ...(changedRowsOnly ? { flags: ['-FOUND_ROWS'] } : {}),
  })
  try {
    await connection.execute('create temporary table sessions (token_hash char(64) primary key, user_id varchar(36), expires_at datetime(3), last_seen_at datetime(3))')
    await connection.execute('create temporary table sys_user (user_name varchar(36) primary key, real_name varchar(80), status integer)')
    // Freeze time on this isolated connection so each UPDATE really changes
    // zero values. The default driver still reports one matched row.
    await connection.query('set timestamp = ?', [Math.floor(Date.now() / 1000)])
    const token = randomBytes(32).toString('base64url')
    const tokenHash = hashSessionToken(token)
    const userId = 'isolated_rowcount_test'
    const userName = 'Isolated authentication test'
    await connection.execute('insert into sys_user values (?, ?, 1)', [userId, userName])
    await connection.execute('insert into sessions values (?, ?, date_add(utc_timestamp(3), interval 1 day), utc_timestamp(3))', [tokenHash, userId])

    let updates = 0
    let selects = 0
    let lastAffectedRows = -1
    const database: AppDatabase = {
      async check() { await connection.execute('select 1') },
      async close() {},
      async getConnection() { throw new Error('This authenticator must not introduce a transaction') },
      async execute(sql, values = []) {
        updates++
        const [result] = await connection.execute<ResultSetHeader>(sql, [...values])
        lastAffectedRows = result.affectedRows
        return { affectedRows: result.affectedRows, insertId: result.insertId }
      },
      async queryRows<Row extends object>(sql: string, values: readonly ExecuteValues[] = []): Promise<Row[]> {
        selects++
        const [rows] = await connection.execute<RowDataPacket[]>(sql, [...values])
        return rows as unknown as Row[]
      },
    }
    const authentication = createMySqlAuthenticationService(database)
    const expectedUser = { userId, userName }
    assert.deepEqual(await authentication.authenticate(token), expectedUser)
    assert.equal(lastAffectedRows, changedRowsOnly ? 0 : 1)
    checks++

    const concurrent = await Promise.all(Array.from({ length: 100 }, () => authentication.authenticate(token)))
    assert.ok(concurrent.every(user => user?.userId === userId && user.userName === userName))
    assert.equal(updates, 101)
    assert.equal(selects, 101, 'Exactly one existing SELECT for each authentication, with no retry')
    checks++

    await connection.execute('update sessions set expires_at = date_sub(utc_timestamp(3), interval 1 second)')
    assert.equal(await authentication.authenticate(token), null)
    assert.equal(lastAffectedRows, 0)
    checks++

    await connection.execute('update sessions set expires_at = date_add(utc_timestamp(3), interval 1 day)')
    await connection.execute('update sys_user set status = 0')
    assert.equal(await authentication.authenticate(token), null)
    checks++

    await connection.execute('delete from sys_user where user_name = ?', [userId])
    assert.equal(await authentication.authenticate(token), null)
    checks++

    await connection.execute('insert into sys_user values (?, ?, 1)', [userId, userName])
    assert.deepEqual(await authentication.authenticate(token), expectedUser)
    await connection.execute('delete from sessions where token_hash = ?', [tokenHash])
    assert.equal(await authentication.authenticate(token), null)
    checks++

    assert.equal(await authentication.authenticate(randomBytes(32).toString('base64url')), null)
    checks++
    assert.equal(updates, selects, 'Every authentication executes exactly one UPDATE and one authoritative SELECT')
    console.log(JSON.stringify({
      changedRowsOnly,
      concurrentValidRequests: concurrent.length,
      expiredDisabledMissingAndRevokedRejected: true,
    }))
  } finally {
    // Connection close releases all fixture tables, including on assertion failure.
    await connection.end()
  }
}

console.log(`Session row-count MySQL regression passed: ${checks} scenarios; both driver semantics, valid concurrent sessions, expired/disabled/missing/revoked and unknown-token rejection.`)
