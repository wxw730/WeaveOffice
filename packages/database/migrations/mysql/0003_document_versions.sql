ALTER TABLE documents
  ADD COLUMN collaboration_generation BIGINT UNSIGNED NOT NULL DEFAULT 1
  AFTER collaboration_sequence;
-- statement-breakpoint
CREATE TABLE document_versions (
  id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
  document_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  file_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  created_by CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  deleted_at DATETIME(3) NULL,
  UNIQUE KEY document_versions_file_unique (file_id),
  KEY document_versions_document_created_idx (document_id, created_at, id),
  KEY document_versions_creator_idx (created_by, created_at),
  CONSTRAINT document_versions_document_id_documents_id_fk
    FOREIGN KEY (document_id) REFERENCES documents (id) ON DELETE CASCADE,
  CONSTRAINT document_versions_file_id_uploaded_files_id_fk
    FOREIGN KEY (file_id) REFERENCES uploaded_files (id) ON DELETE RESTRICT,
  CONSTRAINT document_versions_created_by_users_id_fk
    FOREIGN KEY (created_by) REFERENCES users (user_id) ON DELETE RESTRICT
) ENGINE = InnoDB DEFAULT CHARACTER SET = utf8mb4 COLLATE = utf8mb4_0900_ai_ci;
