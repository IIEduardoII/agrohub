CREATE TABLE `agrohub_assignments` (
	`id` varchar(36) NOT NULL,
	`user_id` varchar(36) NOT NULL,
	`field_id` varchar(36) NOT NULL,
	`assigned_by` varchar(36) NOT NULL,
	`assigned_at` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `agrohub_assignments_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `agrohub_audit` (
	`id` varchar(36) NOT NULL,
	`farm_id` varchar(36) NOT NULL,
	`user_id` varchar(36) NOT NULL,
	`entity_type` varchar(80) NOT NULL,
	`entity_id` varchar(36) NOT NULL,
	`action` varchar(100) NOT NULL,
	`details` json,
	`occurred_at` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `agrohub_audit_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `agrohub_farms` (
	`id` varchar(36) NOT NULL,
	`name` varchar(180) NOT NULL,
	`region` varchar(180),
	`created_by` varchar(36) NOT NULL,
	`created_at` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `agrohub_farms_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `agrohub_fields` (
	`id` varchar(36) NOT NULL,
	`farm_id` varchar(36) NOT NULL,
	`name` varchar(160) NOT NULL,
	`area_hectares` double NOT NULL,
	`crop` varchar(100) NOT NULL,
	`coordinates` json NOT NULL,
	`status` enum('healthy','attention','critical','unvisited') NOT NULL DEFAULT 'unvisited',
	`last_visit_at` timestamp,
	`created_at` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `agrohub_fields_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `agrohub_occurrences` (
	`id` varchar(36) NOT NULL,
	`farm_id` varchar(36) NOT NULL,
	`field_id` varchar(36) NOT NULL,
	`user_id` varchar(36) NOT NULL,
	`severity` enum('low','medium','high','critical') NOT NULL,
	`phenology` varchar(100) NOT NULL,
	`symptoms` json NOT NULL,
	`latitude` double,
	`longitude` double,
	`notes` varchar(2000),
	`captured_at` timestamp NOT NULL,
	`sync_status` enum('synced','pending_sync') NOT NULL DEFAULT 'synced',
	`created_at` timestamp NOT NULL DEFAULT (now()),
	`server_updated_at` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `agrohub_occurrences_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `agrohub_photos` (
	`id` varchar(36) NOT NULL,
	`occurrence_id` varchar(36) NOT NULL,
	`object_key` varchar(512) NOT NULL,
	`sha256` varchar(64) NOT NULL,
	`created_at` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `agrohub_photos_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `agrohub_references` (
	`id` varchar(36) NOT NULL,
	`user_id` varchar(36) NOT NULL,
	`title` varchar(180) NOT NULL,
	`scientific_name` varchar(180),
	`culture` varchar(100) NOT NULL,
	`description` varchar(2000) NOT NULL,
	`object_key` varchar(512),
	`created_at` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `agrohub_references_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `agrohub_sessions` (
	`token_hash` varchar(64) NOT NULL,
	`user_id` varchar(36) NOT NULL,
	`expires_at` timestamp NOT NULL,
	`created_at` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `agrohub_sessions_token_hash` PRIMARY KEY(`token_hash`)
);
--> statement-breakpoint
CREATE TABLE `agrohub_treatments` (
	`id` varchar(36) NOT NULL,
	`farm_id` varchar(36) NOT NULL,
	`occurrence_id` varchar(36),
	`field_id` varchar(36) NOT NULL,
	`product` varchar(180) NOT NULL,
	`dose_per_hectare` double NOT NULL,
	`volume_spray` double NOT NULL,
	`deadline` timestamp,
	`status` enum('planned','executed') NOT NULL DEFAULT 'planned',
	`planned_by` varchar(36) NOT NULL,
	`executed_by` varchar(36),
	`executed_at` timestamp,
	`weather` varchar(500),
	`quantity_used` double,
	`created_at` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `agrohub_treatments_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `agrohub_users` (
	`id` varchar(36) NOT NULL,
	`name` varchar(160) NOT NULL,
	`email` varchar(320) NOT NULL,
	`password_hash` varchar(255) NOT NULL,
	`role` enum('owner','admin','user') NOT NULL DEFAULT 'user',
	`farm_id` varchar(36),
	`active` boolean NOT NULL DEFAULT true,
	`created_at` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `agrohub_users_id` PRIMARY KEY(`id`),
	CONSTRAINT `agrohub_users_email_unique` UNIQUE(`email`)
);
--> statement-breakpoint
CREATE INDEX `agro_assignments_user_idx` ON `agrohub_assignments` (`user_id`);--> statement-breakpoint
CREATE INDEX `agro_assignments_field_idx` ON `agrohub_assignments` (`field_id`);--> statement-breakpoint
CREATE INDEX `agro_audit_farm_idx` ON `agrohub_audit` (`farm_id`);--> statement-breakpoint
CREATE INDEX `agro_audit_entity_idx` ON `agrohub_audit` (`entity_type`,`entity_id`);--> statement-breakpoint
CREATE INDEX `agro_fields_farm_idx` ON `agrohub_fields` (`farm_id`);--> statement-breakpoint
CREATE INDEX `agro_occurrences_farm_idx` ON `agrohub_occurrences` (`farm_id`);--> statement-breakpoint
CREATE INDEX `agro_occurrences_field_idx` ON `agrohub_occurrences` (`field_id`);--> statement-breakpoint
CREATE INDEX `agro_occurrences_created_idx` ON `agrohub_occurrences` (`created_at`);--> statement-breakpoint
CREATE INDEX `agro_photos_occurrence_idx` ON `agrohub_photos` (`occurrence_id`);--> statement-breakpoint
CREATE INDEX `agro_references_user_idx` ON `agrohub_references` (`user_id`);--> statement-breakpoint
CREATE INDEX `agro_sessions_user_idx` ON `agrohub_sessions` (`user_id`);--> statement-breakpoint
CREATE INDEX `agro_treatments_farm_idx` ON `agrohub_treatments` (`farm_id`);--> statement-breakpoint
CREATE INDEX `agro_treatments_field_idx` ON `agrohub_treatments` (`field_id`);