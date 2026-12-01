CREATE TABLE `agrohub_user_permissions` (
	`id` text PRIMARY KEY NOT NULL,
	`farm_id` text NOT NULL,
	`user_id` text NOT NULL,
	`capability` text NOT NULL,
	`allowed` integer NOT NULL,
	`changed_by` text NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`farm_id`) REFERENCES `agrohub_farms`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `agrohub_users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`changed_by`) REFERENCES `agrohub_users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `agro_user_permission_unique_idx` ON `agrohub_user_permissions` (`farm_id`,`user_id`,`capability`);--> statement-breakpoint
CREATE INDEX `agro_user_permissions_user_idx` ON `agrohub_user_permissions` (`user_id`,`farm_id`);