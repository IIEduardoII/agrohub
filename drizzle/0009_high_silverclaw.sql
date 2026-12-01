ALTER TABLE `agrohub_harvests` ADD `updated_at` integer NOT NULL DEFAULT 0;--> statement-breakpoint
UPDATE `agrohub_harvests` SET `updated_at` = `created_at` WHERE `updated_at` = 0;--> statement-breakpoint
ALTER TABLE `agrohub_seasons` ADD `updated_at` integer NOT NULL DEFAULT 0;--> statement-breakpoint
UPDATE `agrohub_seasons` SET `updated_at` = `created_at` WHERE `updated_at` = 0;
