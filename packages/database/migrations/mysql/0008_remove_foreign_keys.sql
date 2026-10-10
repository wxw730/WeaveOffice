-- Keep columns, unique constraints and indexes. Relations are maintained by
-- application transactions; this migration does not remove any business data.
ALTER TABLE documents DROP FOREIGN KEY documents_owner_id_users_id_fk;
-- statement-breakpoint
ALTER TABLE sessions DROP FOREIGN KEY sessions_user_id_users_id_fk;
-- statement-breakpoint
ALTER TABLE document_members
  DROP FOREIGN KEY document_members_document_id_documents_id_fk,
  DROP FOREIGN KEY document_members_user_id_users_id_fk;
-- statement-breakpoint
ALTER TABLE document_shares
  DROP FOREIGN KEY document_shares_document_id_documents_id_fk,
  DROP FOREIGN KEY document_shares_created_by_users_id_fk;
-- statement-breakpoint
-- The FK formerly created this index implicitly. Keep it as an explicit index.
ALTER TABLE document_shares
  RENAME INDEX document_shares_created_by_users_id_fk TO document_shares_creator_idx;
-- statement-breakpoint
ALTER TABLE yjs_document_snapshots
  DROP FOREIGN KEY yjs_document_snapshots_document_id_documents_id_fk;
-- statement-breakpoint
ALTER TABLE yjs_document_updates
  DROP FOREIGN KEY yjs_document_updates_document_id_documents_id_fk;
-- statement-breakpoint
ALTER TABLE uploaded_files
  DROP FOREIGN KEY uploaded_files_owner_id_users_id_fk,
  DROP FOREIGN KEY uploaded_files_document_id_documents_id_fk;
-- statement-breakpoint
ALTER TABLE document_versions
  DROP FOREIGN KEY document_versions_document_id_documents_id_fk,
  DROP FOREIGN KEY document_versions_file_id_uploaded_files_id_fk,
  DROP FOREIGN KEY document_versions_created_by_users_id_fk;
