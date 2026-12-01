ALTER TABLE `agrohub_users` ADD `password_reset_token_hash` text;--> statement-breakpoint
ALTER TABLE `agrohub_users` ADD `password_reset_expires_at` integer;--> statement-breakpoint
ALTER TABLE `agrohub_users` ADD `password_reset_requested_at` integer;--> statement-breakpoint
CREATE UNIQUE INDEX `agro_users_password_reset_token_idx` ON `agrohub_users` (`password_reset_token_hash`);