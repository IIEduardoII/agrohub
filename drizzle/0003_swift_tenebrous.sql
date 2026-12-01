CREATE TABLE `agrohub_tasks` (
	`id` text PRIMARY KEY NOT NULL,
	`farm_id` text NOT NULL,
	`field_id` text NOT NULL,
	`created_by` text NOT NULL,
	`assigned_to` text,
	`title` text NOT NULL,
	`description` text,
	`due_at` integer,
	`status` text DEFAULT 'open' NOT NULL,
	`completed_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`farm_id`) REFERENCES `agrohub_farms`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`field_id`) REFERENCES `agrohub_fields`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`created_by`) REFERENCES `agrohub_users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`assigned_to`) REFERENCES `agrohub_users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `agro_tasks_farm_idx` ON `agrohub_tasks` (`farm_id`);--> statement-breakpoint
CREATE INDEX `agro_tasks_field_idx` ON `agrohub_tasks` (`field_id`);--> statement-breakpoint
CREATE INDEX `agro_tasks_assigned_idx` ON `agrohub_tasks` (`assigned_to`,`status`);