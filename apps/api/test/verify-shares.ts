import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

import {
  createPostgresAuthenticationService,
  SESSION_COOKIE_NAME,
} from '@weaveoffice/auth'
import {
  createPostgresDatabase,
  readDatabaseConfig,
} from '@weaveoffice/database'
import { createPostgresDocumentService } from '@weaveoffice/documents'
import { createPostgresDocumentShareService } from '@weaveoffice/sharing'

import { createApiServer } from '../src/routes/index.js'

async function verify(): Promise<void> {
  const database = createPostgresDatabase(readDatabaseConfig())
  const authentication = createPostgresAuthenticationService(database)
  const documents = createPostgresDocumentService(database)
  const shares = createPostgresDocumentShareService(database)
  const suffix = randomUUID()
  const userIds: string[] = []

  try {
    const owner = await authentication.register({
      displayName: 'Share Owner',
      email: `share-owner-${suffix}@example.test`,
      password: 'verification-password',
    })
    const visitor = await authentication.register({
      displayName: 'Share Visitor',
      email: `share-visitor-${suffix}@example.test`,
      password: 'verification-password',
    })
    const member = await authentication.register({
      displayName: 'Share Member',
      email: `share-member-${suffix}@example.test`,
      password: 'verification-password',
    })
    userIds.push(owner.user.id, visitor.user.id, member.user.id)

    const document = await documents.create(owner.user.id, {
      title: 'Share Verification Sheet',
      type: 'spreadsheet',
    })
    await documents.addMember(
      owner.user.id,
      document.id,
      member.user.email,
      'editor',
    )

    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000)
    const created = await shares.create(owner.user.id, document.id, {
      role: 'viewer',
      expiresAt,
    })
    assert.equal(created.share.documentId, document.id)
    assert.equal(created.share.role, 'viewer')
    assert.equal(created.share.expiresAt?.toISOString(), expiresAt.toISOString())
    assert.equal(created.share.tokenHint, created.token.slice(-8))
    assert.ok(created.token.length >= 32)

    const storedShare = await database.pool.query<{
      password_hash: string | null
      revoked_at: Date | null
      token_hash: string
    }>(
      `select token_hash, password_hash, revoked_at
       from document_shares where id = $1`,
      [created.share.id],
    )
    assert.notEqual(storedShare.rows[0]?.token_hash, created.token)
    assert.equal(storedShare.rows[0]?.password_hash, null)
    assert.equal(storedShare.rows[0]?.revoked_at, null)

    const resolved = await shares.resolve(created.token)
    assert.equal(resolved?.document.collaborationKey, document.collaborationKey)
    assert.equal(resolved?.share.role, 'viewer')
    assert.equal((await shares.list(owner.user.id, document.id)).length, 1)

    assert.equal(
      await authentication.authorizeDocument(
        visitor.token,
        document.collaborationKey,
      ),
      null,
    )
    assert.equal(
      (
        await authentication.authorizeDocument(
          visitor.token,
          document.collaborationKey,
          created.token,
        )
      )?.role,
      'viewer',
    )
    assert.equal(
      (
        await authentication.authorizeDocument(
          member.token,
          document.collaborationKey,
          created.token,
        )
      )?.role,
      'editor',
      'Direct member permission must take precedence over a share link.',
    )

    await database.pool.query(
      'update document_shares set password_hash = $2 where id = $1',
      [created.share.id, 'reserved-password-hash'],
    )
    assert.equal(await shares.resolve(created.token), null)
    assert.equal(
      await authentication.authorizeDocument(
        visitor.token,
        document.collaborationKey,
        created.token,
      ),
      null,
      'A future password-protected share must fail closed until verified.',
    )
    await database.pool.query(
      'update document_shares set password_hash = null where id = $1',
      [created.share.id],
    )

    const apiServer = createApiServer({ authentication, documents, shares })
    const ownerCookie = `${SESSION_COOKIE_NAME}=${owner.token}`
    const visitorCookie = `${SESSION_COOKIE_NAME}=${visitor.token}`

    try {
      const unauthenticatedCreate = await apiServer.inject({
        method: 'POST',
        url: `/api/v1/documents/${document.id}/shares`,
        payload: { role: 'viewer' },
      })
      assert.equal(unauthenticatedCreate.statusCode, 401)

      const deniedCreate = await apiServer.inject({
        method: 'POST',
        url: `/api/v1/documents/${document.id}/shares`,
        headers: { cookie: visitorCookie },
        payload: { role: 'viewer' },
      })
      assert.equal(deniedCreate.statusCode, 403)
      assert.equal(
        deniedCreate.json().error.code,
        'DOCUMENT_SHARE_CREATE_DENIED',
      )

      const createResponse = await apiServer.inject({
        method: 'POST',
        url: `/api/v1/documents/${document.id}/shares`,
        headers: { cookie: ownerCookie },
        payload: {
          role: 'editor',
          expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
        },
      })
      assert.equal(createResponse.statusCode, 201)
      assert.equal(createResponse.json().share.role, 'editor')
      const editorShareToken = createResponse.json().token as string

      const listResponse = await apiServer.inject({
        method: 'GET',
        url: `/api/v1/documents/${document.id}/shares`,
        headers: { cookie: ownerCookie },
      })
      assert.equal(listResponse.statusCode, 200)
      assert.equal(listResponse.json().shares.length, 2)
      assert.equal('token' in listResponse.json().shares[0], false)

      const resolvedResponse = await apiServer.inject({
        method: 'GET',
        url: `/api/v1/shares/${encodeURIComponent(editorShareToken)}`,
        headers: { cookie: visitorCookie },
      })
      assert.equal(resolvedResponse.statusCode, 200)
      assert.equal(
        resolvedResponse.json().document.collaborationKey,
        document.collaborationKey,
      )

      const accessResponse = await apiServer.inject({
        method: 'GET',
        url: `/api/v1/documents/${document.collaborationKey}/access?shareToken=${encodeURIComponent(editorShareToken)}`,
        headers: { cookie: visitorCookie },
      })
      assert.equal(accessResponse.statusCode, 200)
      assert.equal(accessResponse.json().role, 'editor')

      const invalidExpiry = await apiServer.inject({
        method: 'POST',
        url: `/api/v1/documents/${document.id}/shares`,
        headers: { cookie: ownerCookie },
        payload: {
          role: 'viewer',
          expiresAt: new Date(Date.now() - 1_000).toISOString(),
        },
      })
      assert.equal(invalidExpiry.statusCode, 400)
      assert.equal(
        invalidExpiry.json().error.code,
        'DOCUMENT_SHARE_EXPIRES_AT_INVALID',
      )
    } finally {
      await apiServer.close()
    }

    await database.pool.query(
      'update document_shares set expires_at = now() - interval \'1 second\' where id = $1',
      [created.share.id],
    )
    assert.equal(await shares.resolve(created.token), null)
    assert.equal(
      await authentication.authorizeDocument(
        visitor.token,
        document.collaborationKey,
        created.token,
      ),
      null,
    )

    console.log(
      'Share verification passed: owner-only creation/listing, hashed bearer tokens, viewer/editor roles, member precedence, expiry, REST resolution, and share-aware document authorization.',
    )
  } finally {
    try {
      if (userIds.length > 0) {
        await database.pool.query(
          'delete from documents where owner_id = any($1::uuid[])',
          [userIds],
        )
        await database.pool.query('delete from users where id = any($1::uuid[])', [
          userIds,
        ])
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
