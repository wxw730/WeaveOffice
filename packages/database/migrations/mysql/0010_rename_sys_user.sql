-- Preserve existing identities, names, status and password hashes. Fail rather
-- than overwrite an unrelated sys_user table if the target already exists.
RENAME TABLE users TO sys_user;
