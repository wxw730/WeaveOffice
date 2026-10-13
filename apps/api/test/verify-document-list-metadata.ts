import assert from 'node:assert/strict'

import { SESSION_COOKIE_NAME, type AuthenticationService } from '@weaveoffice/auth'
import type { DocumentService } from '@weaveoffice/documents'
import { createDocumentExporter } from '@weaveoffice/document-export'
import { createDocxImporter, encodeInitialDocumentUpdate } from '@weaveoffice/document-import'
import { DOCX_MIME_TYPE, DOCUMENT_LISTS_KEY, DOCUMENT_PROPERTIES_KEY, MAX_DOCUMENT_LISTS_JSON_LENGTH } from '@weaveoffice/shared'
import * as Y from 'yjs'

import { createListMetadataDocx } from '../../../packages/document-import/test/list-metadata-fixture.js'
import { createApiServer } from '../src/routes/index.js'

const id = '11111111-1111-4111-8111-111111111111'
const validDocx = await createListMetadataDocx()
const importer = createDocxImporter()
const sample = await importer.importDocx(validDocx, { fileName: 'lists.docx' })
const snapshots = new Map<string, Uint8Array>()
const authentication: AuthenticationService = {
  async authenticate(token) { return token === 'owner' ? { userId: 'owner', userName: 'Owner' } : null },
  async authorizeDocument(token, key) {
    return token === 'owner' && snapshots.has(key) ? {
      document: { id: key, title: 'Lists', type: 'document', collaborationGeneration: 1 },
      role: 'owner', user: { userId: 'owner', userName: 'Owner' },
    } : null
  },
  async login() { return null }, async logout() {},
  async register() { throw new Error('Unused') },
}
const unused = async () => { throw new Error('Unexpected document operation') }
let createCount = 0
const documents: DocumentService = {
  addMember: unused, addMembers: unused, listMembers: unused, list: unused, rename: unused,
  permanentlyDelete: unused, restore: unused, removeMember: unused,
  trash: unused, transferOwnership: unused, updateMemberRole: unused,
  updateMembers: unused, removeMembers: unused,
  async create(_owner, input, update) {
    assert(update)
    createCount += 1
    snapshots.set(id, update)
    return {
      id, collaborationKey: id, title: input.title, type: input.type,
      role: 'owner', status: 'active', createdAt: new Date(), updatedAt: new Date(), trashedAt: null,
    }
  },
}
const server = createApiServer({
  authentication, documents, documentImporter: importer,
  documentExporter: createDocumentExporter({ async load(key) { return snapshots.get(key) ?? null } }),
})
const headers = { cookie: `${SESSION_COOKIE_NAME}=owner`, 'content-type': DOCX_MIME_TYPE }
type ErrorBody = { error: { code: string; message: string } }
try {
  const imported = await server.inject({ method: 'POST', url: '/api/v1/imports/docx?fileName=lists.docx', headers, payload: Buffer.from(validDocx) })
  assert.equal(imported.statusCode, 201, imported.body)
  assert.equal(createCount, 1)
  const exported = await server.inject({ method: 'GET', url: `/api/v1/documents/${id}/export/docx`, headers })
  assert.equal(exported.statusCode, 200, exported.body)
  const roundTrip = await importer.importDocx(exported.rawPayload, { fileName: 'exported.docx' })
  assert.match(roundTrip.document.body?.dataStream ?? '', /AUD-05 列表正文/u)

  const rejected = await server.inject({
    method: 'POST', url: '/api/v1/imports/docx?fileName=oversized.docx', headers,
    payload: Buffer.from(await createListMetadataDocx({ numberingCount: 1, levelText: 'x'.repeat(120000) })),
  })
  assert.equal(rejected.statusCode, 413, rejected.body)
  assert.equal(rejected.json<ErrorBody>().error.code, 'DOCUMENT_LISTS_TOO_LARGE')
  assert.match(rejected.json<ErrorBody>().error.message, /避免丢失格式/u)
  assert.equal(createCount, 1, 'reject before creating a document')

  for (const [raw, code, status] of [
    [' '.repeat(MAX_DOCUMENT_LISTS_JSON_LENGTH + 1), 'DOCUMENT_LISTS_TOO_LARGE', 413],
    ['{', 'DOCUMENT_LISTS_INVALID', 409],
    ['null', 'DOCUMENT_LISTS_INVALID', 409],
  ] as const) {
    const corrupt = new Y.Doc()
    try {
      Y.applyUpdate(corrupt, encodeInitialDocumentUpdate(sample.document))
      corrupt.getMap(DOCUMENT_PROPERTIES_KEY).set(DOCUMENT_LISTS_KEY, raw)
      snapshots.set(id, Y.encodeStateAsUpdate(corrupt))
      const response = await server.inject({ method: 'GET', url: `/api/v1/documents/${id}/export/docx`, headers })
      assert.equal(response.statusCode, status, response.body)
      assert.equal(response.json<ErrorBody>().error.code, code)
      assert.match(response.headers['content-type'] ?? '', /application\/json/u)
      assert.equal(corrupt.getMap(DOCUMENT_PROPERTIES_KEY).get(DOCUMENT_LISTS_KEY), raw)
    } finally { corrupt.destroy() }
  }
} finally { await server.close() }
console.log('AUD-05 HTTP verification passed: import/export, oversize 413, invalid data 409 and no document creation on rejection.')
