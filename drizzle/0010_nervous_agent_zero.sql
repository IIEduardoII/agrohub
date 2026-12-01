ALTER TABLE `agrohub_finance_entries` ADD `season_id` text REFERENCES agrohub_seasons(id);--> statement-breakpoint
ALTER TABLE `agrohub_finance_entries` ADD `updated_at` integer NOT NULL DEFAULT 0;--> statement-breakpoint
UPDATE `agrohub_finance_entries` SET `updated_at` = `created_at` WHERE `updated_at` = 0;--> statement-breakpoint
ALTER TABLE `agrohub_finance_entries` ADD `voided_at` integer;--> statement-breakpoint
ALTER TABLE `agrohub_finance_entries` ADD `void_reason` text;--> statement-breakpoint
CREATE INDEX `agro_finance_season_idx` ON `agrohub_finance_entries` (`season_id`);
