ALTER TABLE `agrohub_tasks` ADD `repeat_group_id` text;--> statement-breakpoint
ALTER TABLE `agrohub_tasks` ADD `repeat_rule` text;--> statement-breakpoint
ALTER TABLE `agrohub_tasks` ADD `repeat_index` integer;--> statement-breakpoint
ALTER TABLE `agrohub_tasks` ADD `repeat_count` integer;--> statement-breakpoint
CREATE UNIQUE INDEX `agro_tasks_repeat_occurrence_unique_idx` ON `agrohub_tasks` (`repeat_group_id`,`repeat_index`) WHERE "agrohub_tasks"."repeat_group_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `agro_tasks_repeat_group_idx` ON `agrohub_tasks` (`repeat_group_id`);