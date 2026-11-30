import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'

import { createMySqlAuthenticationService, SESSION_COOKIE_NAME } from '@weaveoffice/auth'
import { createMySqlDatabase, readDatabaseConfig, type AppDatabase, type DatabaseConnection } from '@weaveoffice/database'
import { createMySqlDocumentService, MAX_DOCUMENT_MEMBER_BATCH_SIZE, type AddDocumentMemberInput } from '@weaveoffice/documents'
import type { CollaborationAccessRefresh } from '@weaveoffice/shared'

import { cleanupDatabaseTestUsers } from '../../../scripts/test-database-fixtures.js'
import { createApiServer } from '../src/routes/index.js'
import { createCollaborationAccessRefresher } from '../src/collaboration-admin-client.js'
import type { ApiReply } from '../src/routes/api-server.js'
import { MEMBER_ACCESS_REFRESH_CHUNK_SIZE, notifyDocumentMemberBatchAccess } from '../src/routes/notify-collaboration-access.js'

interface BatchBody {
  members: Array<{ userId: string; role: 'owner' | 'editor' | 'viewer'; updatedAt: string }>
  addedUserIds: string[]
  existingUserIds: string[]
}

interface UpdateBatchBody {
  members: BatchBody['members']
  updatedUserIds: string[]
  unchangedUserIds: string[]
}

interface RemoveBatchBody {
  removedUserIds: string[]
  absentUserIds: string[]
}

async function verify(): Promise<void> {
  const database = createMySqlDatabase(readDatabaseConfig())
  const authentication = createMySqlAuthenticationService(database)
  const documents = createMySqlDocumentService(database)
  const fixtureIds: string[] = []
  const suffix = randomUUID().slice(0, 12)
  const targets = Array.from({ length: MAX_DOCUMENT_MEMBER_BATCH_SIZE + 6 }, (_, index) => `mb-${suffix}-${index}`)
  const caseVariant = targets[0]!.toUpperCase()
  const notifications: CollaborationAccessRefresh[] = []
  let failNotification = false
  let failNotificationUserId: string | undefined
  const api = createApiServer({ authentication, documents, accessRefresher: {
    async refresh(event, signal) {
      assert.ok(signal, 'batch notification must pass an overall deadline')
      assert.ok('userIds' in event && event.userIds && event.userIds.length <= MEMBER_ACCESS_REFRESH_CHUNK_SIZE)
      notifications.push(event)
      if (failNotification || (failNotificationUserId && event.userIds.includes(failNotificationUserId))) {
        throw new Error('Injected permission notification failure')
      }
    },
  } })

  try {
    const owner = await authentication.register({ userId: `mb-owner-${suffix}`, userName: 'Batch owner', password: 'verification-password' })
    fixtureIds.push(owner.user.userId)
    const hashes = await database.queryRows<{ password_hash: string }>('select password_hash from sys_user where user_name = ?', [owner.user.userId])
    assert.ok(hashes[0])
    // Test-only users share a valid fixture hash; never modify existing users.
    const fixtureTargets = [...targets, caseVariant]
    fixtureIds.push(...fixtureTargets)
    await database.execute(
      `insert into sys_user (user_name, real_name, password_hash) values ${fixtureTargets.map(() => '(?, ?, ?)').join(', ')}`,
      fixtureTargets.flatMap((id) => [id, `Batch user ${id}`, hashes[0]!.password_hash]),
    )
    const doc = await documents.create(owner.user.userId, { title: 'Batch spreadsheet', type: 'spreadsheet' })
    const cookie = `${SESSION_COOKIE_NAME}=${owner.token}`
    const url = '/api/v1/documents/members/batch'
    const request = (payload: unknown, sessionCookie: string | undefined = cookie, path = url) => api.inject({
      method: 'POST', url: path, payload,
      headers: sessionCookie ? { cookie: sessionCookie } : {},
    })
    const input: AddDocumentMemberInput[] = [
      { userId: targets[1]!, role: 'editor' },
      { userId: targets[2]!, role: 'viewer' },
    ]
    // Empty string deliberately removes authentication; undefined uses owner.
    assert.equal((await request({ documentId: doc.id, members: input }, '')).statusCode, 401)
    for (const payload of [
      {}, { members: null }, { members: [] }, { members: [{ userId: targets[0], role: 'owner' }] },
      { members: [{ userId: ' bad-user', role: 'viewer' }] },
      { members: [{ userId: targets[0], role: 'viewer', extra: true }] },
      { members: input, extra: true },
      { members: Array.from({ length: MAX_DOCUMENT_MEMBER_BATCH_SIZE + 1 }, (_, i) => ({ userId: `missing-${i}`, role: 'viewer' })) },
    ]) assert.equal((await request({ documentId: doc.id, ...payload })).statusCode, 400)
    for (const documentId of [undefined, null, '', 'not-a-uuid', 'sheet:demo', 123, {}, []]) {
      assert.equal((await request({ documentId, members: input })).statusCode, 400)
    }
    assert.equal((await request({ members: input })).statusCode, 400, 'documentId must be supplied in JSON')
    assert.equal((await request({ members: input }, cookie, `${url}?documentId=${doc.id}`)).statusCode, 400, 'query parameters cannot replace JSON documentId')
    assert.equal((await request({ members: input }, cookie, `/api/v1/documents/${doc.id}/members/batch`)).statusCode, 404, 'the old add-only URL is no longer registered')
    for (const inputs of [
      [{ userId: targets[0]!, role: 'editor' }, { userId: targets[0]!, role: 'viewer' }],
      [{ userId: targets[0]!, role: 'editor' }, { userId: targets[0]!, role: 'editor' }],
    ]) {
      const duplicate = await request({ documentId: doc.id, members: inputs })
      assert.equal(duplicate.statusCode, 400)
      assert.equal(duplicate.json<{ error: { code: string } }>().error.code, 'DOCUMENT_MEMBER_BATCH_INVALID')
    }
    assert.equal(notifications.length, 0)
    assert.equal((await documents.listMembers(owner.user.userId, doc.id)).length, 1)

    const added = await request({ documentId: doc.id, members: input })
    assert.equal(added.statusCode, 200, added.body)
    const body = added.json<BatchBody>()
    assert.deepEqual(body.addedUserIds, [targets[1], targets[2]])
    assert.deepEqual(body.existingUserIds, [])
    assert.deepEqual(body.members.map(({ userId, role }) => [userId, role]), [[targets[1], 'editor'], [targets[2], 'viewer']])
    assert.deepEqual(notifications, [{ documentId: doc.id, userIds: [targets[1], targets[2]] }])

    const editor = await authentication.login(targets[1]!, 'verification-password')
    const viewer = await authentication.login(targets[2]!, 'verification-password')
    const outsider = await authentication.login(targets[3]!, 'verification-password')
    assert.ok(editor && viewer && outsider)
    assert.equal((await authentication.authorizeDocument(editor.token, doc.collaborationKey))?.role, 'editor')
    assert.equal((await authentication.authorizeDocument(viewer.token, doc.collaborationKey))?.role, 'viewer')
    for (const user of [editor, viewer, outsider]) {
      const denied = await request({ documentId: doc.id, members: [{ userId: 'unregistered-user', role: 'editor' }] }, `${SESSION_COOKIE_NAME}=${user.token}`)
      assert.equal(denied.statusCode, 403)
      assert.equal(denied.json<{ error: { code: string } }>().error.code, 'DOCUMENT_MEMBER_MANAGE_DENIED')
    }
    assert.equal(notifications.length, 1, 'rejected requests must not notify collaboration')

    const repeat = await request({ documentId: doc.id, members: input })
    assert.equal(repeat.statusCode, 200)
    assert.deepEqual(repeat.json<BatchBody>().addedUserIds, [])
    assert.deepEqual(repeat.json<BatchBody>().existingUserIds, [targets[1], targets[2]])
    assert.deepEqual(repeat.json<BatchBody>().members, body.members, 'idempotent replay must not update timestamps or roles')
    const mixed = await request({ documentId: doc.id, members: [
      { userId: owner.user.userId, role: 'viewer' },
      { userId: targets[1], role: 'viewer' },
      { userId: targets[4], role: 'editor' },
      { userId: targets[2], role: 'editor' },
    ] })
    assert.equal(mixed.statusCode, 200)
    assert.deepEqual(mixed.json<BatchBody>().members.map(({ role }) => role), ['owner', 'editor', 'editor', 'viewer'])
    assert.deepEqual(mixed.json<BatchBody>().addedUserIds, [targets[4]])
    assert.deepEqual(mixed.json<BatchBody>().existingUserIds, [owner.user.userId, targets[1], targets[2]])

    const beforeUnknown = notifications.length
    const missing = await request({ documentId: doc.id, members: [
      { userId: targets[5], role: 'editor' }, { userId: `missing-${suffix}`, role: 'viewer' },
    ] })
    assert.equal(missing.statusCode, 404)
    assert.equal(missing.json<{ error: { code: string } }>().error.code, 'DOCUMENT_USER_NOT_FOUND')
    assert.equal((await documents.listMembers(owner.user.userId, doc.id)).some(({ userId }) => userId === targets[5]), false)
    assert.equal(notifications.length, beforeUnknown)
    assert.equal((await request({ documentId: randomUUID(), members: input })).statusCode, 403)
    await documents.trash(owner.user.userId, doc.id)
    assert.equal((await request({ documentId: doc.id, members: input })).statusCode, 403)
    await documents.restore(owner.user.userId, doc.id)

    const word = await documents.create(owner.user.userId, { title: 'Batch Word', type: 'document' })
    assert.equal((await request({ documentId: word.id, members: input })).statusCode, 200)
    assert.equal((await authentication.authorizeDocument(editor.token, word.collaborationKey))?.document.type, 'document')
    assert.equal((await authentication.authorizeDocument(viewer.token, word.collaborationKey))?.role, 'viewer')

    const largeInput = targets.slice(0, MAX_DOCUMENT_MEMBER_BATCH_SIZE).map((userId, index) => ({ userId, role: index % 2 ? 'viewer' as const : 'editor' as const }))
    for (const size of [100, 1000, MAX_DOCUMENT_MEMBER_BATCH_SIZE]) {
      const bulk = await documents.create(owner.user.userId, { title: `${size} members`, type: 'spreadsheet' })
      const beforeBulk = notifications.length
      const started = performance.now()
      const bulkResponse = await request({ documentId: bulk.id, members: largeInput.slice(0, size) })
      assert.equal(bulkResponse.statusCode, 200, bulkResponse.body)
      assert.equal(bulkResponse.json<BatchBody>().members.length, size)
      assert.equal(bulkResponse.json<BatchBody>().addedUserIds.length, size)
      assert.equal((await documents.listMembers(owner.user.userId, bulk.id)).length, size + 1)
      const groups = notifications.slice(beforeBulk)
      assert.equal(groups.length, Math.ceil(size / MEMBER_ACCESS_REFRESH_CHUNK_SIZE))
      assert.deepEqual(groups.flatMap(event => 'userIds' in event ? event.userIds ?? [] : []), targets.slice(0, size))
      assert.ok(groups.every(event => 'documentId' in event && event.documentId === bulk.id))
      console.log(`PASS ${size} members: ${groups.length} bounded notification groups, ${(performance.now() - started).toFixed(1)}ms (local SQL and stub notifications)`)
    }

    const lateUnknown = await documents.create(owner.user.userId, { title: 'Late missing user', type: 'document' })
    const unknownResponse = await request({ documentId: lateUnknown.id, members: [
      ...largeInput.slice(0, 1000), { userId: `zz-missing-${suffix}`, role: 'editor' },
    ] })
    assert.equal(unknownResponse.statusCode, 404)
    assert.equal((await documents.listMembers(owner.user.userId, lateUnknown.id)).length, 1, 'a missing user in a later SQL group must reject the entire request')

    const partialNotice = await documents.create(owner.user.userId, { title: 'Middle notification failure', type: 'spreadsheet' })
    const beforePartial = notifications.length
    failNotificationUserId = targets[400]
    const partial = await request({ documentId: partialNotice.id, members: largeInput.slice(0, 1000) })
    assert.equal(partial.statusCode, 503)
    assert.equal(notifications.length - beforePartial, 10, 'later groups still get attempted after a middle failure')
    assert.equal((await documents.listMembers(owner.user.userId, partialNotice.id)).length, 1001, 'notification failure must not undo committed permissions')
    failNotificationUserId = undefined
    const beforeRetry = notifications.length
    const noticeRetry = await request({ documentId: partialNotice.id, members: largeInput.slice(0, 1000) })
    assert.equal(noticeRetry.statusCode, 200)
    assert.deepEqual(noticeRetry.json<BatchBody>().addedUserIds, [])
    assert.equal(noticeRetry.json<BatchBody>().existingUserIds.length, 1000)
    assert.equal(notifications.length - beforeRetry, 10, 'idempotent retry must send all groups again')

    const rollbackDoc = await documents.create(owner.user.userId, { title: 'Rollback', type: 'document' })
    let inserts = 0
    const failing: AppDatabase = { ...database, async getConnection() {
      const connection = await database.getConnection()
      return { ...connection, async execute(sql, values) {
        const result = await connection.execute(sql, values)
        if (sql.startsWith('insert into document_members')) {
          assert.ok(values && values.length <= 500 * 3, 'each SQL insert must contain at most 500 users')
          if (++inserts === 2) throw new Error('Injected failure after second bulk insert')
        }
        return result
      } } satisfies DatabaseConnection
    } }
    await assert.rejects(createMySqlDocumentService(failing).addMembers(owner.user.userId, rollbackDoc.id, largeInput.slice(0, 1001)), /Injected failure/)
    assert.equal(inserts, 2)
    assert.equal((await documents.listMembers(owner.user.userId, rollbackDoc.id)).length, 1, 'SQL failure must roll back every inserted member')

    const concurrent = await documents.create(owner.user.userId, { title: 'Concurrent add', type: 'spreadsheet' })
    const overlap = await Promise.all([
      documents.addMembers(owner.user.userId, concurrent.id, [{ userId: targets[0]!, role: 'editor' }, { userId: targets[1]!, role: 'viewer' }]),
      documents.addMembers(owner.user.userId, concurrent.id, [{ userId: targets[0]!, role: 'viewer' }, { userId: targets[2]!, role: 'editor' }]),
    ])
    assert.equal(overlap.reduce((sum, result) => sum + result.addedUserIds.length, 0), 3)
    assert.equal(overlap[0]!.members[0]!.role, overlap[1]!.members[0]!.role, 'later concurrent add must not overwrite the first grant')
    assert.equal((await documents.listMembers(owner.user.userId, concurrent.id)).length, 4)

    const caseDoc = await documents.create(owner.user.userId, { title: 'Exact user IDs', type: 'document' })
    const cases = await documents.addMembers(owner.user.userId, caseDoc.id, [
      { userId: targets[0]!, role: 'editor' }, { userId: caseVariant, role: 'viewer' },
    ])
    assert.deepEqual(cases.addedUserIds, [targets[0], caseVariant])
    assert.deepEqual(cases.members.map(({ role }) => role), ['editor', 'viewer'], 'differently cased IDs are separate users under ascii_bin')

    failNotification = true
    const failedNotice = await request({ documentId: doc.id, members: [{ userId: targets[5], role: 'viewer' }] })
    assert.equal(failedNotice.statusCode, 503)
    assert.equal(failedNotice.json<{ error: { code: string } }>().error.code, 'COLLABORATION_ACCESS_REFRESH_FAILED')
    assert.ok((await documents.listMembers(owner.user.userId, doc.id)).some(({ userId }) => userId === targets[5]))
    failNotification = false
    const retried = await request({ documentId: doc.id, members: [{ userId: targets[5], role: 'editor' }] })
    assert.equal(retried.statusCode, 200)
    assert.deepEqual(retried.json<BatchBody>().addedUserIds, [])
    assert.equal(retried.json<BatchBody>().members[0]?.role, 'viewer')
    assert.deepEqual(notifications.at(-1), { documentId: doc.id, userIds: [targets[5]] })

    const changes = await documents.create(owner.user.userId, { title: 'Batch role changes/removals', type: 'spreadsheet' })
    await documents.addMembers(owner.user.userId, changes.id, largeInput)
    const updateUrl = `/api/v1/documents/${changes.id}/members/batch-update`
    const removeUrl = `/api/v1/documents/${changes.id}/members/batch-remove`
    const updateInput = [{ userId: targets[0]!, role: 'viewer' as const }, { userId: targets[1]!, role: 'editor' as const }, { userId: targets[2]!, role: 'editor' as const }]
    const operationPaths = [updateUrl, removeUrl]
    const nonOwnerCookies: string[] = [editor.token, viewer.token, outsider.token].map(token => `${SESSION_COOKIE_NAME}=${token}`)
    for (const path of operationPaths) {
      const valid = path === updateUrl ? { members: updateInput } : { userIds: [targets[0]] }
      assert.equal((await request(valid, '', path)).statusCode, 401)
      for (const nonOwnerCookie of nonOwnerCookies) {
        assert.equal((await request(valid, nonOwnerCookie, path)).statusCode, 403)
      }
      const invalid = path === updateUrl ? [
        {}, { members: [] }, { members: null }, { members: [null] },
        { members: [{ userId: targets[0], role: 'owner' }] },
        { members: [{ userId: targets[0], role: 'viewer', extra: true }] },
        { members: [...largeInput, largeInput[0]] },
        { members: [updateInput[0], updateInput[0]] },
        { members: [{ userId: ' bad-id', role: 'viewer' }] }, { members: updateInput, extra: true },
      ] : [
        {}, { userIds: [] }, { userIds: null }, { userIds: [null] },
        { userIds: [...targets.slice(0, 3000), targets[3000]] },
        { userIds: [targets[0], targets[0]] }, { userIds: [' bad-id'] },
        { userIds: [targets[0]], extra: true },
      ]
      for (const payload of invalid) assert.equal((await request(payload, cookie, path)).statusCode, 400)
      const action = path === updateUrl ? 'batch-update' : 'batch-remove'
      assert.equal((await request(valid, cookie, `/api/v1/documents/not-uuid/members/${action}`)).statusCode, 400)
      assert.equal((await request(valid, cookie, `/api/v1/documents/${randomUUID()}/members/${action}`)).statusCode, 403)
      await documents.trash(owner.user.userId, changes.id)
      assert.equal((await request(valid, cookie, path)).statusCode, 403)
      await documents.restore(owner.user.userId, changes.id)
    }
    const beforeGuard = notifications.length
    const initialRoles = await documents.listMembers(owner.user.userId, changes.id)
    for (const payload of [
      { members: [...updateInput, { userId: targets[3005], role: 'viewer' }] },
      { members: [...updateInput, { userId: `unknown-${suffix}`, role: 'viewer' }] },
    ]) {
      const result = await request(payload, cookie, updateUrl)
      assert.equal(result.statusCode, 404)
      assert.equal(result.json<{ error: { code: string } }>().error.code, 'DOCUMENT_MEMBER_NOT_FOUND')
    }
    for (const [path, payload] of [
      [updateUrl, { members: [...updateInput, { userId: owner.user.userId, role: 'viewer' }] }],
      [removeUrl, { userIds: [targets[0], owner.user.userId] }],
    ] as const) {
      const result = await request(payload, cookie, path)
      assert.equal(result.statusCode, 409)
      assert.equal(result.json<{ error: { code: string } }>().error.code, 'DOCUMENT_MEMBER_OWNER_IMMUTABLE')
    }
    assert.deepEqual(await documents.listMembers(owner.user.userId, changes.id), initialRoles, 'failed preflight must not change any member')
    assert.equal(notifications.length, beforeGuard)

    const changed = await request({ members: updateInput }, cookie, updateUrl)
    assert.equal(changed.statusCode, 200, changed.body)
    const changedBody = changed.json<UpdateBatchBody>()
    assert.deepEqual(changedBody.updatedUserIds, [targets[0], targets[1]])
    assert.deepEqual(changedBody.unchangedUserIds, [targets[2]])
    assert.deepEqual(changedBody.members.map(({ role }) => role), ['viewer', 'editor', 'editor'])
    const unchanged = await request({ members: updateInput }, cookie, updateUrl)
    assert.equal(unchanged.statusCode, 200)
    assert.deepEqual(unchanged.json<UpdateBatchBody>().members, changedBody.members, 'unchanged update preserves timestamps')
    assert.deepEqual(unchanged.json<UpdateBatchBody>().updatedUserIds, [])
    assert.deepEqual(notifications.at(-1), { documentId: changes.id, userIds: updateInput.map(({ userId }) => userId) })

    const reversedInput = largeInput.map(({ userId, role }) => ({ userId, role: role === 'editor' ? 'viewer' as const : 'editor' as const }))
    const beforeAll = notifications.length
    const startedUpdate = performance.now()
    const allChanged = await request({ members: reversedInput }, cookie, updateUrl)
    assert.equal(allChanged.statusCode, 200, allChanged.body)
    assert.equal(allChanged.json<UpdateBatchBody>().members.length, 3000)
    assert.equal(allChanged.json<UpdateBatchBody>().updatedUserIds.length, 2998)
    assert.deepEqual(allChanged.json<UpdateBatchBody>().members.map(({ userId, role }) => ({ userId, role })), reversedInput)
    assert.equal(notifications.length - beforeAll, 30)
    console.log(`PASS 3000-member update: 30 notification groups, ${(performance.now() - startedUpdate).toFixed(1)}ms (local SQL and stub notifications)`)

    // Execute two real 500-user SQL groups, then fail before commit. Neither
    // operation may expose partial permissions after transaction rollback.
    const rollbackBaseline = await documents.listMembers(owner.user.userId, changes.id)
    for (const operation of ['update', 'delete'] as const) {
      let writes = 0
      const failureDatabase: AppDatabase = { ...database, async getConnection() {
        const connection = await database.getConnection()
        return { ...connection, async execute(sql, values) {
          const result = await connection.execute(sql, values)
          if (sql.startsWith(`${operation} document_members`) || sql.startsWith('delete from document_members') && operation === 'delete') {
            assert.ok(values && values.length <= (operation === 'update' ? 502 : 501), 'write SQL stays bounded to 500 users')
            if (++writes === 2) throw new Error(`Injected ${operation} failure after second SQL group`)
          }
          return result
        } } satisfies DatabaseConnection
      } }
      const failingService = createMySqlDocumentService(failureDatabase)
      const action = operation === 'update'
        ? failingService.updateMembers(owner.user.userId, changes.id, largeInput)
        : failingService.removeMembers(owner.user.userId, changes.id, targets.slice(0, 1001))
      await assert.rejects(action, /Injected .* failure/)
      assert.equal(writes, 2)
      assert.deepEqual(await documents.listMembers(owner.user.userId, changes.id), rollbackBaseline, `${operation} must roll back all groups and timestamps`)
    }

    failNotification = true
    const failedUpdate = await request({ members: [largeInput[0]] }, cookie, updateUrl)
    assert.equal(failedUpdate.statusCode, 503)
    assert.equal((await documents.listMembers(owner.user.userId, changes.id)).find(({ userId }) => userId === targets[0])?.role, 'editor')
    failNotification = false
    const beforeUpdateRetry = notifications.length
    const updateRetry = await request({ members: [largeInput[0]] }, cookie, updateUrl)
    assert.equal(updateRetry.statusCode, 200)
    assert.deepEqual(updateRetry.json<UpdateBatchBody>().unchangedUserIds, [targets[0]])
    assert.equal(notifications.length, beforeUpdateRetry + 1)
    failNotification = true
    const failedRemove = await request({ userIds: [targets[0]] }, cookie, removeUrl)
    assert.equal(failedRemove.statusCode, 503)
    assert.equal((await documents.listMembers(owner.user.userId, changes.id)).some(({ userId }) => userId === targets[0]), false)
    failNotification = false
    const beforeRemoveRetry = notifications.length
    const removeRetry = await request({ userIds: [targets[0]] }, cookie, removeUrl)
    assert.equal(removeRetry.statusCode, 200)
    assert.deepEqual(removeRetry.json<RemoveBatchBody>(), { removedUserIds: [], absentUserIds: [targets[0]] })
    assert.equal(notifications.length, beforeRemoveRetry + 1, 'absent users must also receive permission refresh on retry')

    const beforeRemoval = notifications.length
    const startedRemove = performance.now()
    const allRemoved = await request({ userIds: targets.slice(0, 3000) }, cookie, removeUrl)
    assert.equal(allRemoved.statusCode, 200, allRemoved.body)
    assert.deepEqual(allRemoved.json<RemoveBatchBody>(), { removedUserIds: targets.slice(1, 3000), absentUserIds: [targets[0]] })
    assert.equal(notifications.length - beforeRemoval, 30)
    assert.equal((await documents.listMembers(owner.user.userId, changes.id)).length, 1)
    console.log(`PASS 3000-member removal: 30 notification groups, ${(performance.now() - startedRemove).toFixed(1)}ms (local SQL and stub notifications)`)
    const removedAgain = await request({ userIds: targets.slice(0, 3000) }, cookie, removeUrl)
    assert.deepEqual(removedAgain.json<RemoveBatchBody>(), { removedUserIds: [], absentUserIds: targets.slice(0, 3000) })
    assert.equal((await documents.listMembers(owner.user.userId, doc.id)).some(({ userId }) => userId === targets[1]), true, 'other documents are unaffected')
    assert.equal((await authentication.authenticate(editor.token))?.userId, targets[1], 'removal must not delete accounts or sessions')
    const unknownRemove = await request({ userIds: [targets[3005], `unknown-${suffix}`] }, cookie, removeUrl)
    assert.equal(unknownRemove.statusCode, 200)
    assert.deepEqual(unknownRemove.json<RemoveBatchBody>().absentUserIds, [targets[3005], `unknown-${suffix}`])

    const wordUpdate = await request({ members: [{ userId: targets[1], role: 'viewer' }, { userId: targets[2], role: 'editor' }] }, cookie, `/api/v1/documents/${word.id}/members/batch-update`)
    assert.equal(wordUpdate.statusCode, 200)
    assert.equal((await authentication.authorizeDocument(editor.token, word.collaborationKey))?.role, 'viewer')
    assert.equal((await authentication.authorizeDocument(viewer.token, word.collaborationKey))?.role, 'editor')
    assert.equal((await request({ userIds: [targets[1], targets[2]] }, cookie, `/api/v1/documents/${word.id}/members/batch-remove`)).statusCode, 200)
    assert.equal(await authentication.authorizeDocument(editor.token, word.collaborationKey), null)
    assert.equal(await authentication.authorizeDocument(viewer.token, word.collaborationKey), null)
    const exactUpdate = await documents.updateMembers(owner.user.userId, caseDoc.id, [{ userId: caseVariant, role: 'editor' }])
    assert.deepEqual(exactUpdate.updatedUserIds, [caseVariant])
    await documents.removeMembers(owner.user.userId, caseDoc.id, [caseVariant])
    assert.ok((await documents.listMembers(owner.user.userId, caseDoc.id)).some(({ userId }) => userId === targets[0]), 'case-distinct IDs must not be removed together')

    const race = await documents.create(owner.user.userId, { title: 'Concurrent changes', type: 'document' })
    await documents.addMembers(owner.user.userId, race.id, input)
    const removeOverlap = await Promise.all([
      documents.removeMembers(owner.user.userId, race.id, [targets[1]!, targets[2]!]),
      documents.removeMembers(owner.user.userId, race.id, [targets[1]!]),
    ])
    assert.equal(removeOverlap.reduce((sum, result) => sum + result.removedUserIds.length, 0), 2)
    await documents.addMembers(owner.user.userId, race.id, [input[0]!])
    const racingChanges = await Promise.allSettled([
      documents.updateMembers(owner.user.userId, race.id, [{ userId: targets[1]!, role: 'viewer' }]),
      documents.removeMembers(owner.user.userId, race.id, [targets[1]!]),
    ])
    for (const result of racingChanges) {
      if (result.status === 'rejected') assert.equal((result.reason as { code: string }).code, 'DOCUMENT_MEMBER_NOT_FOUND')
    }
    assert.equal((await documents.listMembers(owner.user.userId, race.id)).length, 1, 'update/removal races must not recreate members')

    for (const operation of [
      documents.addMembers(owner.user.userId, doc.id, []),
      documents.updateMembers(owner.user.userId, doc.id, []),
      documents.removeMembers(owner.user.userId, doc.id, []),
    ]) await assert.rejects(operation, { code: 'DOCUMENT_MEMBER_BATCH_INVALID' })
    console.log('Batch member verification passed: add/update/remove, owner/auth guards, 3000 users, bounded SQL/notifications, exact IDs, no-op timestamps, missing targets, complete multi-group rollback, concurrent operations, Word/Excel authorization and notification retries.')
  } finally {
    await api.close()
    await cleanupDatabaseTestUsers(database, fixtureIds)
    await database.close()
  }
}

async function verifyNotificationDeadline(): Promise<void> {
  // A stalled control endpoint must not turn 30 groups into 30 x 8s waits.
  const endpoint = createServer((request) => { request.resume() })
  const api = createApiServer()
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await new Promise<void>(resolve => endpoint.listen(0, '127.0.0.1', resolve))
    const address = endpoint.address()
    assert.ok(address && typeof address !== 'string')
    const client = createCollaborationAccessRefresher({ baseUrl: `http://127.0.0.1:${address.port}`, token: 'test-control-token' })
    let status = 0, payload: unknown, calls = 0
    const reply: ApiReply = {
      code(value) { status = value; return reply },
      header() { return reply }, type() { return reply },
      send(value) { payload = value; return reply },
    }
    const controller = new AbortController()
    timer = setTimeout(() => controller.abort(), 100)
    const started = performance.now()
    const completed = await notifyDocumentMemberBatchAccess(api, reply, {
      async refresh(event, signal) { calls++; await client.refresh(event, signal) },
    }, randomUUID(), Array.from({ length: 3000 }, (_, i) => `deadline-${i}`), controller.signal)
    assert.equal(completed, false)
    assert.equal(status, 503)
    assert.equal(calls, 1, 'expired deadline must stop later notification groups')
    assert.ok(performance.now() - started < 2000, 'caller deadline must override the 8-second request timeout')
    assert.equal((payload as { error: { code: string } }).error.code, 'COLLABORATION_ACCESS_REFRESH_FAILED')
    console.log('PASS overall notification deadline: pending HTTP cancelled, later groups stopped, committed-operation 503 returned.')
  } finally {
    clearTimeout(timer)
    endpoint.closeAllConnections()
    await new Promise<void>(resolve => endpoint.close(() => resolve()))
    await api.close()
  }
}

await verify()
await verifyNotificationDeadline()
