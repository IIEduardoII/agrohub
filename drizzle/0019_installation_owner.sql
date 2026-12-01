CREATE TABLE `agrohub_installation_owner` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_user_id` text NOT NULL,
	FOREIGN KEY (`owner_user_id`) REFERENCES `agrohub_users`(`id`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "agro_installation_owner_singleton_check" CHECK("agrohub_installation_owner"."id" = 'primary')
);
--> statement-breakpoint
-- Preserve the original installation owner from the immutable creator of the oldest workspace.
-- If a legacy installation has no workspace, fail closed: no full-instance backup access is granted.
INSERT OR IGNORE INTO `agrohub_installation_owner` (`id`, `owner_user_id`)
SELECT 'primary', `created_by` FROM `agrohub_workspaces`
ORDER BY `created_at` ASC, `id` ASC LIMIT 1;
