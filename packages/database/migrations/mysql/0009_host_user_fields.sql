-- Align user-directory fields with the host. Document/session references keep
-- their current names and values. No foreign keys or content changes.
ALTER TABLE users
  RENAME COLUMN user_name TO real_name,
  RENAME COLUMN user_id TO user_name,
  ADD COLUMN status TINYINT UNSIGNED NOT NULL DEFAULT 1 AFTER real_name;
