ALTER TABLE yjs_document_snapshots
  CHANGE COLUMN sequence revision_no BIGINT UNSIGNED NOT NULL,
  RENAME INDEX yjs_document_snapshots_document_sequence_unique
    TO yjs_document_snapshots_document_revision_no_unique;
-- statement-breakpoint
ALTER TABLE yjs_document_updates
  CHANGE COLUMN sequence revision_no BIGINT UNSIGNED NOT NULL,
  RENAME INDEX yjs_document_updates_document_sequence_unique
    TO yjs_document_updates_document_revision_no_unique;
