-- WeaveOffice MySQL 8 initial schema, equivalent to application migrations
-- 0001_initial.sql through 0010_rename_sys_user.sql (no foreign keys).
-- Run this file only against a new/empty database. The database must be created
-- by the internal MySQL platform/DBA first and selected by the mysql client.

CREATE TABLE database_migrations (
  version VARCHAR(255) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
  checksum CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  executed_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
) ENGINE = InnoDB DEFAULT CHARACTER SET = utf8mb4 COLLATE = utf8mb4_0900_ai_ci;

CREATE TABLE sys_user (
  user_name CHAR(36) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
  real_name VARCHAR(120) NOT NULL,
  status TINYINT UNSIGNED NOT NULL DEFAULT 1,
  password_hash TEXT NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
) ENGINE = InnoDB DEFAULT CHARACTER SET = utf8mb4 COLLATE = utf8mb4_0900_ai_ci;

CREATE TABLE documents (
  id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
  owner_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  collaboration_key VARCHAR(255) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  collaboration_sequence BIGINT UNSIGNED NOT NULL DEFAULT 0,
  collaboration_generation BIGINT UNSIGNED NOT NULL DEFAULT 1,
  type ENUM('spreadsheet', 'document') NOT NULL DEFAULT 'spreadsheet',
  status ENUM('active', 'trashed') NOT NULL DEFAULT 'active',
  title VARCHAR(255) NOT NULL,
  model_version INT NOT NULL DEFAULT 1,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  trashed_at DATETIME(3) NULL,
  UNIQUE KEY documents_collaboration_key_unique (collaboration_key),
  KEY documents_owner_status_updated_idx (owner_id, status, updated_at)
) ENGINE = InnoDB DEFAULT CHARACTER SET = utf8mb4 COLLATE = utf8mb4_0900_ai_ci;

CREATE TABLE sessions (
  id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
  user_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  token_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  expires_at DATETIME(3) NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  last_seen_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY sessions_token_hash_unique (token_hash),
  KEY sessions_user_idx (user_id),
  KEY sessions_expires_at_idx (expires_at)
) ENGINE = InnoDB DEFAULT CHARACTER SET = utf8mb4 COLLATE = utf8mb4_0900_ai_ci;

CREATE TABLE document_members (
  document_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  user_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  role ENUM('owner', 'editor', 'viewer') NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (document_id, user_id),
  KEY document_members_user_idx (user_id)
) ENGINE = InnoDB DEFAULT CHARACTER SET = utf8mb4 COLLATE = utf8mb4_0900_ai_ci;

CREATE TABLE document_shares (
  id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
  document_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  created_by CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  token_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  token_hint VARCHAR(12) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  role ENUM('editor', 'viewer') NOT NULL,
  expires_at DATETIME(3) NULL,
  password_hash TEXT NULL,
  revoked_at DATETIME(3) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY document_shares_token_hash_unique (token_hash),
  KEY document_shares_document_created_idx (document_id, created_at),
  KEY document_shares_expires_at_idx (expires_at),
  KEY document_shares_creator_idx (created_by)
) ENGINE = InnoDB DEFAULT CHARACTER SET = utf8mb4 COLLATE = utf8mb4_0900_ai_ci;

-- Only Yjs incremental updates remain in MySQL. Full snapshot bodies are in
-- QingStor; this table stores their object key and integrity metadata.
CREATE TABLE yjs_document_snapshots (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  document_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  revision_no BIGINT UNSIGNED NOT NULL,
  object_key VARCHAR(1024) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  byte_size BIGINT UNSIGNED NOT NULL,
  sha256 CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  etag VARCHAR(255) CHARACTER SET ascii COLLATE ascii_bin NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY yjs_document_snapshots_document_revision_no_unique
    (document_id, revision_no)
) ENGINE = InnoDB DEFAULT CHARACTER SET = utf8mb4 COLLATE = utf8mb4_0900_ai_ci;

CREATE TABLE yjs_document_updates (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  document_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  revision_no BIGINT UNSIGNED NOT NULL,
  `update` LONGBLOB NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY yjs_document_updates_document_revision_no_unique
    (document_id, revision_no)
) ENGINE = InnoDB DEFAULT CHARACTER SET = utf8mb4 COLLATE = utf8mb4_0900_ai_ci;

CREATE TABLE uploaded_files (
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
  KEY uploaded_files_document_status_created_idx (document_id, status, created_at)
) ENGINE = InnoDB DEFAULT CHARACTER SET = utf8mb4 COLLATE = utf8mb4_0900_ai_ci;

CREATE TABLE document_versions (
  id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
  document_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  file_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  created_by CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  deleted_at DATETIME(3) NULL,
  UNIQUE KEY document_versions_file_unique (file_id),
  KEY document_versions_document_created_idx (document_id, created_at, id),
  KEY document_versions_creator_idx (created_by, created_at)
) ENGINE = InnoDB DEFAULT CHARACTER SET = utf8mb4 COLLATE = utf8mb4_0900_ai_ci;

-- Keep these exact checksums so the application migration runner can continue
-- with 0011 and later without trying to replay the ten migrations represented
-- by this consolidated schema.
INSERT INTO database_migrations (version, checksum) VALUES
  ('0001_initial.sql', 'b88542d9486ce184d92ccae92a87e699baa387ebd375b8319f065c388c3c61d2'),
  ('0002_uploaded_files.sql', '698673c6138d394c9086563522165fb851835549e6944f3f9167961a76a1c8fa'),
  ('0003_document_versions.sql', '53948be3df69cd740c0cd407ddf4b28a312a20a1b765f553dc4504255460b081'),
  ('0004_stage_collaboration_snapshot_objects.sql', '75a48daff765e022a4765875f22dc62ebf427305de719e40ed85053604b53fdb'),
  ('0005_finalize_collaboration_snapshot_objects.sql', 'cc1aee291d7e814d12ff8081acfe7418cda11629f38d0fdca7a2c2bea351f86a'),
  ('0006_drop_collaboration_snapshot_state_vector.sql', 'b2a02dfce5232db9b975716549a49ea35a57856bd710401437b28605b67fcc8b'),
  ('0007_rename_collaboration_revision_columns.sql', 'fcf75daab9215174fc5b115faf37e8b3bde8ab702c623b3273461e338602a4e7'),
  ('0008_remove_foreign_keys.sql', 'cc9ab76d6ae54605646040234dfdea1a092ffeae90be930cb7ece739b3563fba'),
  ('0009_host_user_fields.sql', '63503a1d40c49cfce238b9a6a6224180b97c45bab3d5d123d9ea6e2914cb0657'),
  ('0010_rename_sys_user.sql', 'c13b10e72d6e697020f5ab5a89ec906fa4ad4c744df6559aceb6ae7409b500d5');
