CREATE TABLE IF NOT EXISTS uploaded_files (
  id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
  owner_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  document_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
  bucket VARCHAR(255) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  object_key VARCHAR(1024) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  original_name VARCHAR(255) NOT NULL,
  content_type VARCHAR(255) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  byte_size BIGINT UNSIGNED NOT NULL,
  sha256 CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  etag VARCHAR(255) CHARACTER SET ascii COLLATE ascii_bin NULL,
  purpose ENUM('import', 'image', 'attachment', 'export', 'archive', 'thumbnail') NOT NULL,
  status ENUM('pending', 'ready', 'deleted') NOT NULL DEFAULT 'pending',
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  deleted_at DATETIME(3) NULL,
  UNIQUE KEY uploaded_files_bucket_object_key_unique (bucket, object_key),
  KEY uploaded_files_owner_status_created_idx (owner_id, status, created_at),
  KEY uploaded_files_document_status_created_idx (document_id, status, created_at),
  CONSTRAINT uploaded_files_owner_id_users_id_fk
    FOREIGN KEY (owner_id) REFERENCES users (user_id) ON DELETE RESTRICT,
  CONSTRAINT uploaded_files_document_id_documents_id_fk
    FOREIGN KEY (document_id) REFERENCES documents (id) ON DELETE SET NULL
) ENGINE = InnoDB DEFAULT CHARACTER SET = utf8mb4 COLLATE = utf8mb4_0900_ai_ci;
