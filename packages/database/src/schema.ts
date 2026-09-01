import {
  bigint,
  bigserial,
  customType,
  index,
  integer,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core'

import { DOCUMENT_TYPES } from '@weaveoffice/shared'

const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType: () => 'bytea',
})

const createdAt = () =>
  timestamp('created_at', { withTimezone: true }).defaultNow().notNull()
const updatedAt = () =>
  timestamp('updated_at', { withTimezone: true }).defaultNow().notNull()

export const documentTypeEnum = pgEnum('document_type', DOCUMENT_TYPES)
export const documentStatusEnum = pgEnum('document_status', [
  'active',
  'trashed',
])
export const documentMemberRoleEnum = pgEnum('document_member_role', [
  'owner',
  'editor',
  'viewer',
])
export const documentShareRoleEnum = pgEnum('document_share_role', [
  'editor',
  'viewer',
])

export const users = pgTable(
  'users',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    email: varchar('email', { length: 320 }).notNull(),
    displayName: varchar('display_name', { length: 120 }).notNull(),
    passwordHash: text('password_hash').notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [uniqueIndex('users_email_unique').on(table.email)],
)

export const sessions = pgTable(
  'sessions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    tokenHash: varchar('token_hash', { length: 64 }).notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: createdAt(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex('sessions_token_hash_unique').on(table.tokenHash),
    index('sessions_user_idx').on(table.userId),
    index('sessions_expires_at_idx').on(table.expiresAt),
  ],
)

export const documents = pgTable(
  'documents',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    ownerId: uuid('owner_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    collaborationKey: varchar('collaboration_key', { length: 255 }).notNull(),
    collaborationSequence: bigint('collaboration_sequence', { mode: 'number' })
      .default(0)
      .notNull(),
    type: documentTypeEnum('type').default('spreadsheet').notNull(),
    status: documentStatusEnum('status').default('active').notNull(),
    title: varchar('title', { length: 255 }).notNull(),
    modelVersion: integer('model_version').default(1).notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    trashedAt: timestamp('trashed_at', { withTimezone: true }),
  },
  (table) => [
    uniqueIndex('documents_collaboration_key_unique').on(
      table.collaborationKey,
    ),
    index('documents_owner_status_updated_idx').on(
      table.ownerId,
      table.status,
      table.updatedAt,
    ),
  ],
)

export const documentMembers = pgTable(
  'document_members',
  {
    documentId: uuid('document_id')
      .notNull()
      .references(() => documents.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: documentMemberRoleEnum('role').notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    primaryKey({
      name: 'document_members_document_user_pk',
      columns: [table.documentId, table.userId],
    }),
    index('document_members_user_idx').on(table.userId),
  ],
)

export const documentShares = pgTable(
  'document_shares',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    documentId: uuid('document_id')
      .notNull()
      .references(() => documents.id, { onDelete: 'cascade' }),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    tokenHash: varchar('token_hash', { length: 64 }).notNull(),
    tokenHint: varchar('token_hint', { length: 12 }).notNull(),
    role: documentShareRoleEnum('role').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    passwordHash: text('password_hash'),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex('document_shares_token_hash_unique').on(table.tokenHash),
    index('document_shares_document_created_idx').on(
      table.documentId,
      table.createdAt,
    ),
    index('document_shares_expires_at_idx').on(table.expiresAt),
  ],
)

export const yjsDocumentSnapshots = pgTable(
  'yjs_document_snapshots',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    documentId: uuid('document_id')
      .notNull()
      .references(() => documents.id, { onDelete: 'cascade' }),
    sequence: bigint('sequence', { mode: 'number' }).notNull(),
    snapshot: bytea('snapshot').notNull(),
    stateVector: bytea('state_vector').notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    uniqueIndex('yjs_document_snapshots_document_sequence_unique').on(
      table.documentId,
      table.sequence,
    ),
  ],
)

export const yjsDocumentUpdates = pgTable(
  'yjs_document_updates',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    documentId: uuid('document_id')
      .notNull()
      .references(() => documents.id, { onDelete: 'cascade' }),
    sequence: bigint('sequence', { mode: 'number' }).notNull(),
    update: bytea('update').notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    uniqueIndex('yjs_document_updates_document_sequence_unique').on(
      table.documentId,
      table.sequence,
    ),
  ],
)
