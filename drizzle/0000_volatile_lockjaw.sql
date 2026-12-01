CREATE TABLE `agrohub_assignments` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`field_id` text NOT NULL,
	`assigned_by` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `agrohub_users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`field_id`) REFERENCES `agrohub_fields`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`assigned_by`) REFERENCES `agrohub_users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `agro_assignments_user_idx` ON `agrohub_assignments` (`user_id`);--> statement-breakpoint
CREATE INDEX `agro_assignments_field_idx` ON `agrohub_assignments` (`field_id`);--> statement-breakpoint
CREATE TABLE `agrohub_audit` (
	`id` text PRIMARY KEY NOT NULL,
	`farm_id` text NOT NULL,
	`user_id` text NOT NULL,
	`entity_type` text NOT NULL,
	`entity_id` text NOT NULL,
	`action` text NOT NULL,
	`details` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`farm_id`) REFERENCES `agrohub_farms`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `agrohub_users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `agro_audit_farm_idx` ON `agrohub_audit` (`farm_id`);--> statement-breakpoint
CREATE INDEX `agro_audit_entity_idx` ON `agrohub_audit` (`entity_type`,`entity_id`);--> statement-breakpoint
CREATE TABLE `agrohub_farms` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`region` text,
	`created_by` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`created_by`) REFERENCES `agrohub_users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `agrohub_fields` (
	`id` text PRIMARY KEY NOT NULL,
	`farm_id` text NOT NULL,
	`name` text NOT NULL,
	`area_hectares` real NOT NULL,
	`crop` text NOT NULL,
	`coordinates` text NOT NULL,
	`status` text DEFAULT 'unvisited' NOT NULL,
	`last_visit_at` integer,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`farm_id`) REFERENCES `agrohub_farms`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `agro_fields_farm_idx` ON `agrohub_fields` (`farm_id`);--> statement-breakpoint
CREATE TABLE `agrohub_occurrences` (
	`id` text PRIMARY KEY NOT NULL,
	`farm_id` text NOT NULL,
	`field_id` text NOT NULL,
	`user_id` text NOT NULL,
	`severity` text NOT NULL,
	`phenology` text NOT NULL,
	`symptoms` text NOT NULL,
	`latitude` real,
	`longitude` real,
	`notes` text,
	`captured_at` integer NOT NULL,
	`sync_status` text DEFAULT 'synced' NOT NULL,
	`resolved` integer DEFAULT false NOT NULL,
	`created_at` integer NOT NULL,
	`server_updated_at` integer NOT NULL,
	FOREIGN KEY (`farm_id`) REFERENCES `agrohub_farms`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`field_id`) REFERENCES `agrohub_fields`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `agrohub_users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `agro_occurrences_farm_idx` ON `agrohub_occurrences` (`farm_id`);--> statement-breakpoint
CREATE INDEX `agro_occurrences_field_idx` ON `agrohub_occurrences` (`field_id`);--> statement-breakpoint
CREATE INDEX `agro_occurrences_created_idx` ON `agrohub_occurrences` (`created_at`);--> statement-breakpoint
CREATE TABLE `agrohub_photos` (
	`id` text PRIMARY KEY NOT NULL,
	`occurrence_id` text NOT NULL,
	`object_key` text NOT NULL,
	`sha256` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`occurrence_id`) REFERENCES `agrohub_occurrences`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `agro_photos_occurrence_idx` ON `agrohub_photos` (`occurrence_id`);--> statement-breakpoint
CREATE TABLE `agrohub_references` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`title` text NOT NULL,
	`scientific_name` text,
	`culture` text NOT NULL,
	`description` text NOT NULL,
	`object_key` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `agrohub_users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `agro_references_user_idx` ON `agrohub_references` (`user_id`);--> statement-breakpoint
CREATE TABLE `agrohub_sessions` (
	`token_hash` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`expires_at` integer NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `agrohub_users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `agro_sessions_user_idx` ON `agrohub_sessions` (`user_id`);--> statement-breakpoint
CREATE TABLE `agrohub_treatments` (
	`id` text PRIMARY KEY NOT NULL,
	`farm_id` text NOT NULL,
	`occurrence_id` text,
	`field_id` text NOT NULL,
	`product` text NOT NULL,
	`dose_per_hectare` real NOT NULL,
	`volume_spray` real NOT NULL,
	`deadline` integer,
	`status` text DEFAULT 'planned' NOT NULL,
	`planned_by` text NOT NULL,
	`executed_by` text,
	`executed_at` integer,
	`weather` text,
	`quantity_used` real,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`farm_id`) REFERENCES `agrohub_farms`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`occurrence_id`) REFERENCES `agrohub_occurrences`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`field_id`) REFERENCES `agrohub_fields`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`planned_by`) REFERENCES `agrohub_users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`executed_by`) REFERENCES `agrohub_users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `agro_treatments_farm_idx` ON `agrohub_treatments` (`farm_id`);--> statement-breakpoint
CREATE INDEX `agro_treatments_field_idx` ON `agrohub_treatments` (`field_id`);--> statement-breakpoint
CREATE TABLE `agrohub_users` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`email` text NOT NULL,
	`password_hash` text NOT NULL,
	`role` text DEFAULT 'user' NOT NULL,
	`farm_id` text,
	`active` integer DEFAULT true NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `agrohub_users_email_unique` ON `agrohub_users` (`email`);--> statement-breakpoint
CREATE INDEX `agro_users_farm_idx` ON `agrohub_users` (`farm_id`);--> statement-breakpoint
CREATE TABLE `users` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`openId` text NOT NULL,
	`name` text,
	`email` text,
	`loginMethod` text,
	`role` text DEFAULT 'user' NOT NULL,
	`createdAt` integer NOT NULL,
	`updatedAt` integer NOT NULL,
	`lastSignedIn` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `users_openId_unique` ON `users` (`openId`);