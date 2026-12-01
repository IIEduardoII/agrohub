DROP INDEX IF EXISTS `agro_pending_owner_idx`;
DROP INDEX IF EXISTS `agro_users_email_verification_token_idx`;
ALTER TABLE `agrohub_users` DROP COLUMN `pending_farm_name`;
ALTER TABLE `agrohub_users` DROP COLUMN `email_verification_sent_at`;
ALTER TABLE `agrohub_users` DROP COLUMN `email_verification_expires_at`;
ALTER TABLE `agrohub_users` DROP COLUMN `email_verification_token_hash`;
ALTER TABLE `agrohub_users` DROP COLUMN `email_verified_at`;
