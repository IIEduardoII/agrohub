CREATE TABLE `agrohub_login_attempts` (
	`key_hash` text PRIMARY KEY NOT NULL,
	`attempts` integer NOT NULL,
	`created_at` integer NOT NULL,
	`expires_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `agro_login_attempts_expiry_idx` ON `agrohub_login_attempts` (`expires_at`);--> statement-breakpoint
CREATE INDEX `agro_login_attempts_created_idx` ON `agrohub_login_attempts` (`created_at`);