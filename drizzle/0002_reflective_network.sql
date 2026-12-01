CREATE TABLE `agrohub_harvests` (
	`id` text PRIMARY KEY NOT NULL,
	`farm_id` text NOT NULL,
	`field_id` text NOT NULL,
	`season_id` text NOT NULL,
	`created_by` text NOT NULL,
	`quantity_kg` real NOT NULL,
	`area_hectares` real,
	`harvested_at` integer NOT NULL,
	`notes` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`farm_id`) REFERENCES `agrohub_farms`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`field_id`) REFERENCES `agrohub_fields`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`season_id`) REFERENCES `agrohub_seasons`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`created_by`) REFERENCES `agrohub_users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `agro_harvests_season_idx` ON `agrohub_harvests` (`season_id`);--> statement-breakpoint
CREATE INDEX `agro_harvests_field_idx` ON `agrohub_harvests` (`field_id`);--> statement-breakpoint
CREATE TABLE `agrohub_seasons` (
	`id` text PRIMARY KEY NOT NULL,
	`farm_id` text NOT NULL,
	`field_id` text NOT NULL,
	`created_by` text NOT NULL,
	`crop` text NOT NULL,
	`name` text NOT NULL,
	`started_at` integer NOT NULL,
	`ended_at` integer,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`farm_id`) REFERENCES `agrohub_farms`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`field_id`) REFERENCES `agrohub_fields`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`created_by`) REFERENCES `agrohub_users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `agro_seasons_farm_idx` ON `agrohub_seasons` (`farm_id`);--> statement-breakpoint
CREATE INDEX `agro_seasons_field_idx` ON `agrohub_seasons` (`field_id`);