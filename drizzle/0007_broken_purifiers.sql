ALTER TABLE `agrohub_users` ADD `email_verified_at` integer;--> statement-breakpoint
ALTER TABLE `agrohub_users` ADD `email_verification_token_hash` text;--> statement-breakpoint
ALTER TABLE `agrohub_users` ADD `email_verification_expires_at` integer;--> statement-breakpoint
ALTER TABLE `agrohub_users` ADD `email_verification_sent_at` integer;--> statement-breakpoint
ALTER TABLE `agrohub_users` ADD `pending_farm_name` text;--> statement-breakpoint
CREATE UNIQUE INDEX `agro_users_email_verification_token_idx` ON `agrohub_users` (`email_verification_token_hash`);--> statement-breakpoint
CREATE UNIQUE INDEX `agro_pending_owner_idx` ON `agrohub_users` (`role`) WHERE role = 'owner' AND email_verified_at IS NULL;--> statement-breakpoint
-- Existing local accounts keep access without having to repeat a confirmation that predates this feature.
UPDATE `agrohub_users` SET `email_verified_at` = `created_at` WHERE `active` = 1 AND `email_verified_at` IS NULL;
