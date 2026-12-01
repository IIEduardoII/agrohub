DROP INDEX `agro_users_password_reset_token_idx`;
ALTER TABLE `agrohub_users` DROP COLUMN `password_reset_requested_at`;
ALTER TABLE `agrohub_users` DROP COLUMN `password_reset_expires_at`;
ALTER TABLE `agrohub_users` DROP COLUMN `password_reset_token_hash`;
