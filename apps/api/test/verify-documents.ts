import assert from 'node:assert/strict'
import { cleanupDatabaseTestUsers } from '../../../scripts/test-database-fixtures.js'
import { randomUUID } from 'node:crypto'

import {
  createMySqlAuthenticationService,
  SESSION_COOKIE_NAME,
} from '@weaveoffice/auth'
import {
  createMySqlDatabase,
  readDatabaseConfig,
} from '@weaveoffice/database'
import { createMySqlDocumentService } from '@weaveoffice/documents'

import { createApiServer } from '../src/routes/index.js'

async function verify(): Promise<void> {
  const database = createMySqlDatabase(readDatabaseConfig())
  const authentication = createMySqlAuthenticationService(database)
  const removedKeys: string[] = []
  const documents = createMySqlDocumentService(database, {
    async save() { throw new Error('Blank documents must not write a snapshot.') },
    async delete({ objectKey }) { removedKeys.push(objectKey) },
  })
  const suffix = randomUUID().slice(0, 8)
  const userIds: string[] = []

  try {
    const owner = await authentication.register({
      userName: 'Document Owner',
      userId: `document-owner-${suffix}`,
      password: 'verification-password',
    })
    const viewer = await authentication.register({
      userName: 'Document Viewer',
      userId: `document-viewer-${suffix}`,
      password: 'verification-password',
    })
    const editor = await authentication.register({
      userName: 'Document Editor',
      userId: `document-editor-${suffix}`,
      password: 'verification-password',
    })
    userIds.push(owner.user.userId, viewer.user.userId, editor.user.userId)

    const created = await documents.create(owner.user.userId, {
      title: '  Product Plan  ',
      type: 'spreadsheet',
    })
    assert.equal(created.id, created.collaborationKey)
    assert.equal(created.title, 'Product Plan')
    assert.equal(created.role, 'owner')
    assert.equal(created.status, 'active')
    assert.deepEqual(
      (await documents.list(owner.user.userId)).map((document) => document.id),
      [created.id],
    )

    await database.execute(
      `insert into document_members (document_id, user_id, role)
       values (?, ?, 'viewer')`,
      [created.id, viewer.user.userId],
    )
    assert.equal((await documents.list(viewer.user.userId))[0]?.role, 'viewer')
    assert.equal(
      await documents.rename(viewer.user.userId, created.id, 'Denied Rename'),
      null,
    )
    const renamed = await documents.rename(
      owner.user.userId,
      created.id,
      '  Renamed Product Plan  ',
    )
    assert.equal(renamed?.title, 'Renamed Product Plan')
    assert.equal(await documents.trash(viewer.user.userId, created.id), null)
    const trashed = await documents.trash(owner.user.userId, created.id)
    assert.equal(trashed?.status, 'trashed')
    assert.ok(trashed?.trashedAt)
    assert.equal((await documents.list(owner.user.userId)).length, 0)
    assert.deepEqual(
      (await documents.list(owner.user.userId, { status: 'trashed' })).map(
        (document) => document.id,
      ),
      [created.id],
    )
    assert.equal(
      (await documents.list(viewer.user.userId, { status: 'trashed' })).length,
      0,
    )
    assert.equal(
      await authentication.authorizeDocument(owner.token, created.collaborationKey),
      null,
    )
    assert.equal(await documents.restore(viewer.user.userId, created.id), null)
    const restored = await documents.restore(owner.user.userId, created.id)
    assert.equal(restored?.status, 'active')
    assert.equal(restored?.trashedAt, null)

    const apiServer = createApiServer({
      authentication,
      documents,
    })
    const ownerCookie = `${SESSION_COOKIE_NAME}=${owner.token}`
    const viewerCookie = `${SESSION_COOKIE_NAME}=${viewer.token}`
    const editorCookie = `${SESSION_COOKIE_NAME}=${editor.token}`

    try {
      const unauthenticatedList = await apiServer.inject({
        method: 'GET',
        url: '/api/v1/documents',
      })
      assert.equal(unauthenticatedList.statusCode, 401)

      const listResponse = await apiServer.inject({
        method: 'GET',
        url: '/api/v1/documents',
        headers: { cookie: ownerCookie },
      })
      assert.equal(listResponse.statusCode, 200)
      assert.equal(listResponse.json().documents[0].title, 'Renamed Product Plan')

      const memberListResponse = await apiServer.inject({
        method: 'GET',
        url: `/api/v1/documents/${created.id}/members`,
        headers: { cookie: viewerCookie },
      })
      assert.equal(memberListResponse.statusCode, 200)
      assert.deepEqual(
        memberListResponse
          .json()
          .members.map((member: { role: string }) => member.role),
        ['owner', 'viewer'],
      )

      const addEditorResponse = await apiServer.inject({
        method: 'POST',
        url: `/api/v1/documents/${created.id}/members`,
        headers: { cookie: ownerCookie },
        payload: { userId: editor.user.userId, role: 'editor' },
      })
      assert.equal(addEditorResponse.statusCode, 201)
      assert.equal(addEditorResponse.json().member.userId, editor.user.userId)
      assert.equal(addEditorResponse.json().member.role, 'editor')

      const duplicateMemberResponse = await apiServer.inject({
        method: 'POST',
        url: `/api/v1/documents/${created.id}/members`,
        headers: { cookie: ownerCookie },
        payload: { userId: editor.user.userId, role: 'viewer' },
      })
      assert.equal(duplicateMemberResponse.statusCode, 409)
      assert.equal(
        duplicateMemberResponse.json().error.code,
        'DOCUMENT_MEMBER_ALREADY_EXISTS',
      )

      const unknownMemberResponse = await apiServer.inject({
        method: 'POST',
        url: `/api/v1/documents/${created.id}/members`,
        headers: { cookie: ownerCookie },
        payload: { userId: `missing-${suffix}`, role: 'viewer' },
      })
      assert.equal(unknownMemberResponse.statusCode, 404)
      assert.equal(
        unknownMemberResponse.json().error.code,
        'DOCUMENT_USER_NOT_FOUND',
      )

      const deniedMemberManagement = await apiServer.inject({
        method: 'PATCH',
        url: `/api/v1/documents/${created.id}/members/${editor.user.userId}`,
        headers: { cookie: viewerCookie },
        payload: { role: 'viewer' },
      })
      assert.equal(deniedMemberManagement.statusCode, 403)
      assert.equal(
        deniedMemberManagement.json().error.code,
        'DOCUMENT_MEMBER_MANAGE_DENIED',
      )

      const updateEditorResponse = await apiServer.inject({
        method: 'PATCH',
        url: `/api/v1/documents/${created.id}/members/${editor.user.userId}`,
        headers: { cookie: ownerCookie },
        payload: { role: 'viewer' },
      })
      assert.equal(updateEditorResponse.statusCode, 200)
      assert.equal(updateEditorResponse.json().member.role, 'viewer')

      const restoreEditorResponse = await apiServer.inject({
        method: 'PATCH',
        url: `/api/v1/documents/${created.id}/members/${editor.user.userId}`,
        headers: { cookie: ownerCookie },
        payload: { role: 'editor' },
      })
      assert.equal(restoreEditorResponse.statusCode, 200)
      assert.equal(restoreEditorResponse.json().member.role, 'editor')

      const removeViewerResponse = await apiServer.inject({
        method: 'DELETE',
        url: `/api/v1/documents/${created.id}/members/${viewer.user.userId}`,
        headers: { cookie: ownerCookie },
      })
      assert.equal(removeViewerResponse.statusCode, 204)
      assert.equal(
        await authentication.authorizeDocument(viewer.token, created.id),
        null,
      )

      const restoreViewerResponse = await apiServer.inject({
        method: 'POST',
        url: `/api/v1/documents/${created.id}/members`,
        headers: { cookie: ownerCookie },
        payload: { userId: viewer.user.userId, role: 'viewer' },
      })
      assert.equal(restoreViewerResponse.statusCode, 201)

      const transferOwnershipResponse = await apiServer.inject({
        method: 'POST',
        url: `/api/v1/documents/${created.id}/transfer-ownership`,
        headers: { cookie: ownerCookie },
        payload: { memberUserId: editor.user.userId },
      })
      assert.equal(transferOwnershipResponse.statusCode, 200)
      assert.equal(
        transferOwnershipResponse
          .json()
          .members.find(
            (member: { userId: string }) => member.userId === owner.user.userId,
          ).role,
        'editor',
      )
      assert.equal(
        transferOwnershipResponse
          .json()
          .members.find(
            (member: { userId: string }) => member.userId === editor.user.userId,
          ).role,
        'owner',
      )
      assert.equal(
        (await documents.list(owner.user.userId))[0]?.role,
        'editor',
      )
      assert.equal(
        (await documents.list(editor.user.userId))[0]?.role,
        'owner',
      )

      const formerOwnerDenied = await apiServer.inject({
        method: 'DELETE',
        url: `/api/v1/documents/${created.id}/members/${viewer.user.userId}`,
        headers: { cookie: ownerCookie },
      })
      assert.equal(formerOwnerDenied.statusCode, 403)

      const transferOwnershipBackResponse = await apiServer.inject({
        method: 'POST',
        url: `/api/v1/documents/${created.id}/transfer-ownership`,
        headers: { cookie: editorCookie },
        payload: { memberUserId: owner.user.userId },
      })
      assert.equal(transferOwnershipBackResponse.statusCode, 200)
      assert.equal(
        transferOwnershipBackResponse
          .json()
          .members.find(
            (member: { userId: string }) => member.userId === owner.user.userId,
          ).role,
        'owner',
      )

      const createResponse = await apiServer.inject({
        method: 'POST',
        url: '/api/v1/documents',
        headers: { cookie: ownerCookie },
        payload: { title: 'API Created Sheet', type: 'spreadsheet' },
      })
      assert.equal(createResponse.statusCode, 201)
      const apiDocument = createResponse.json().document
      assert.equal(apiDocument.id, apiDocument.collaborationKey)
      assert.equal(apiDocument.role, 'owner')
      assert.equal(apiDocument.type, 'spreadsheet')
      assert.equal(
        (
          await authentication.authorizeDocument(
            owner.token,
            apiDocument.collaborationKey,
          )
        )?.role,
        'owner',
      )

      const createOnlineDocumentResponse = await apiServer.inject({
        method: 'POST',
        url: '/api/v1/documents',
        headers: { cookie: ownerCookie },
        payload: { title: 'API Created Document', type: 'document' },
      })
      assert.equal(createOnlineDocumentResponse.statusCode, 201)
      const onlineDocument = createOnlineDocumentResponse.json().document
      assert.equal(onlineDocument.type, 'document')
      assert.equal(
        (
          await authentication.authorizeDocument(
            owner.token,
            onlineDocument.collaborationKey,
          )
        )?.document.type,
        'document',
      )

      const renameResponse = await apiServer.inject({
        method: 'PATCH',
        url: `/api/v1/documents/${apiDocument.id}`,
        headers: { cookie: ownerCookie },
        payload: { title: 'API Renamed Sheet' },
      })
      assert.equal(renameResponse.statusCode, 200)
      assert.equal(renameResponse.json().document.title, 'API Renamed Sheet')

      const deniedRename = await apiServer.inject({
        method: 'PATCH',
        url: `/api/v1/documents/${created.id}`,
        headers: { cookie: viewerCookie },
        payload: { title: 'Viewer Rename' },
      })
      assert.equal(deniedRename.statusCode, 403)

      const deniedTrash = await apiServer.inject({
        method: 'DELETE',
        url: `/api/v1/documents/${created.id}`,
        headers: { cookie: viewerCookie },
      })
      assert.equal(deniedTrash.statusCode, 403)
      assert.deepEqual(deniedTrash.json().error, {
        code: 'DOCUMENT_TRASH_DENIED',
        message: '只有文档所有者可以将文档移入回收站。',
      })

      const trashResponse = await apiServer.inject({
        method: 'DELETE',
        url: `/api/v1/documents/${apiDocument.id}`,
        headers: { cookie: ownerCookie },
      })
      assert.equal(trashResponse.statusCode, 200)
      assert.equal(trashResponse.json().document.status, 'trashed')
      assert.equal(typeof trashResponse.json().document.trashedAt, 'string')
      assert.equal(
        await authentication.authorizeDocument(
          owner.token,
          apiDocument.collaborationKey,
        ),
        null,
      )

      const trashListResponse = await apiServer.inject({
        method: 'GET',
        url: '/api/v1/documents?status=trashed',
        headers: { cookie: ownerCookie },
      })
      assert.equal(trashListResponse.statusCode, 200)
      assert.ok(
        trashListResponse
          .json()
          .documents.some((document: { id: string }) => document.id === apiDocument.id),
      )

      const restoreResponse = await apiServer.inject({
        method: 'POST',
        url: `/api/v1/documents/${apiDocument.id}/restore`,
        headers: { cookie: ownerCookie },
      })
      assert.equal(restoreResponse.statusCode, 200)
      assert.equal(restoreResponse.json().document.status, 'active')
      assert.equal(restoreResponse.json().document.trashedAt, null)

      const secondTrashResponse = await apiServer.inject({
        method: 'DELETE',
        url: `/api/v1/documents/${apiDocument.id}`,
        headers: { cookie: ownerCookie },
      })
      assert.equal(secondTrashResponse.statusCode, 200)
      const snapshotKey = `verification/${randomUUID()}/snapshot.yjs`
      await database.execute(
        `insert into yjs_document_snapshots
           (document_id, revision_no, object_key, byte_size, sha256)
         values (?, 0, ?, 1, ?)`,
        [
          apiDocument.id,
          snapshotKey,
          'd'.repeat(64),
        ],
      )
      await database.execute(
        `insert into yjs_document_updates (document_id, revision_no, \`update\`)
         values (?, 1, ?)`,
        [apiDocument.id, Buffer.from([1])],
      )
      await database.execute(
        `insert into document_shares
           (id, document_id, created_by, token_hash, token_hint, role)
         values (?, ?, ?, ?, ?, 'viewer')`,
        [
          randomUUID(),
          apiDocument.id,
          owner.user.userId,
          randomUUID().replaceAll('-', '').padEnd(64, '0'),
          'cascade1',
        ],
      )

      const permanentDeleteResponse = await apiServer.inject({
        method: 'DELETE',
        url: `/api/v1/documents/${apiDocument.id}/permanent`,
        headers: { cookie: ownerCookie },
      })
      assert.equal(permanentDeleteResponse.statusCode, 204)
      assert.deepEqual(removedKeys, [snapshotKey])
      const cascadeResult = await database.queryRows<{ count: string }>(
        `select (
           (select count(*) from document_members where document_id = ?) +
           (select count(*) from document_shares where document_id = ?) +
           (select count(*) from yjs_document_snapshots where document_id = ?) +
           (select count(*) from yjs_document_updates where document_id = ?) +
           (select count(*) from documents where id = ?)
         ) as count`,
        Array(5).fill(apiDocument.id),
      )
      assert.equal(Number(cascadeResult[0]?.count), 0)

      const repeatedPermanentDelete = await apiServer.inject({
        method: 'DELETE',
        url: `/api/v1/documents/${apiDocument.id}/permanent`,
        headers: { cookie: ownerCookie },
      })
      assert.equal(repeatedPermanentDelete.statusCode, 403)

      const invalidStatus = await apiServer.inject({
        method: 'GET',
        url: '/api/v1/documents?status=unknown',
        headers: { cookie: ownerCookie },
      })
      assert.equal(invalidStatus.statusCode, 400)

      const blankTitle = await apiServer.inject({
        method: 'POST',
        url: '/api/v1/documents',
        headers: { cookie: ownerCookie },
        payload: { title: '   ' },
      })
      assert.equal(blankTitle.statusCode, 400)
    } finally {
      await apiServer.close()
    }

    console.log(
      'Document verification passed: creation, member list/add/role/remove/ownership transfer, owner-only lifecycle operations, permanent cascade deletion, authenticated REST routes, and validation.',
    )
  } finally {
    try {
      if (userIds.length > 0) {
        await cleanupDatabaseTestUsers(database, userIds)
      }
    } finally {
      await database.close()
    }
  }
}

void verify().catch((error: unknown) => {
  console.error(error)
  process.exitCode = 1
})
