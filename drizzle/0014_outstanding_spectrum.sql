ALTER TABLE `agrohub_fields` ADD `deleted_at` integer;--> statement-breakpoint
ALTER TABLE `agrohub_finance_entries` ADD `deleted_at` integer;--> statement-breakpoint
ALTER TABLE `agrohub_harvests` ADD `deleted_at` integer;--> statement-breakpoint
ALTER TABLE `agrohub_occurrences` ADD `deleted_at` integer;--> statement-breakpoint
ALTER TABLE `agrohub_photos` ADD `deleted_at` integer;--> statement-breakpoint
ALTER TABLE `agrohub_references` ADD `deleted_at` integer;--> statement-breakpoint
ALTER TABLE `agrohub_seasons` ADD `deleted_at` integer;--> statement-breakpoint
ALTER TABLE `agrohub_tasks` ADD `deleted_at` integer;--> statement-breakpoint
ALTER TABLE `agrohub_treatments` ADD `deleted_at` integer;