CREATE TABLE `agrohub_workspaces` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`created_by` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`created_by`) REFERENCES `agrohub_users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
ALTER TABLE `agrohub_assignments` ADD `workspace_id` text REFERENCES agrohub_workspaces(id);--> statement-breakpoint
ALTER TABLE `agrohub_audit` ADD `workspace_id` text REFERENCES agrohub_workspaces(id);--> statement-breakpoint
ALTER TABLE `agrohub_farms` ADD `workspace_id` text REFERENCES agrohub_workspaces(id);--> statement-breakpoint
CREATE INDEX `agro_farms_workspace_idx` ON `agrohub_farms` (`workspace_id`);--> statement-breakpoint
ALTER TABLE `agrohub_fields` ADD `workspace_id` text REFERENCES agrohub_workspaces(id);--> statement-breakpoint
ALTER TABLE `agrohub_finance_entries` ADD `workspace_id` text REFERENCES agrohub_workspaces(id);--> statement-breakpoint
ALTER TABLE `agrohub_harvests` ADD `workspace_id` text REFERENCES agrohub_workspaces(id);--> statement-breakpoint
ALTER TABLE `agrohub_occurrences` ADD `workspace_id` text REFERENCES agrohub_workspaces(id);--> statement-breakpoint
ALTER TABLE `agrohub_photos` ADD `workspace_id` text REFERENCES agrohub_workspaces(id);--> statement-breakpoint
ALTER TABLE `agrohub_references` ADD `workspace_id` text REFERENCES agrohub_workspaces(id);--> statement-breakpoint
ALTER TABLE `agrohub_seasons` ADD `workspace_id` text REFERENCES agrohub_workspaces(id);--> statement-breakpoint
ALTER TABLE `agrohub_sessions` ADD `workspace_id` text REFERENCES agrohub_workspaces(id);--> statement-breakpoint
ALTER TABLE `agrohub_tasks` ADD `workspace_id` text REFERENCES agrohub_workspaces(id);--> statement-breakpoint
ALTER TABLE `agrohub_treatments` ADD `workspace_id` text REFERENCES agrohub_workspaces(id);--> statement-breakpoint
ALTER TABLE `agrohub_user_permissions` ADD `workspace_id` text REFERENCES agrohub_workspaces(id);--> statement-breakpoint
ALTER TABLE `agrohub_users` ADD `workspace_id` text REFERENCES agrohub_workspaces(id);--> statement-breakpoint
CREATE INDEX `agro_users_workspace_idx` ON `agrohub_users` (`workspace_id`);--> statement-breakpoint
-- Backfill each existing farm into its own workspace; legacy account/farm links remain intact.
INSERT INTO `agrohub_workspaces` (`id`, `name`, `created_by`, `created_at`) SELECT `id`, `name`, `created_by`, `created_at` FROM `agrohub_farms`;--> statement-breakpoint
INSERT OR IGNORE INTO `agrohub_workspaces` (`id`, `name`, `created_by`, `created_at`) SELECT `id`, `name` || ' · Espaço', `id`, `created_at` FROM `agrohub_users` WHERE `farm_id` IS NULL;--> statement-breakpoint
UPDATE `agrohub_farms` SET `workspace_id` = `id` WHERE `workspace_id` IS NULL;--> statement-breakpoint
UPDATE `agrohub_users` SET `workspace_id` = COALESCE((SELECT `workspace_id` FROM `agrohub_farms` WHERE `agrohub_farms`.`id` = `agrohub_users`.`farm_id`), `agrohub_users`.`id`) WHERE `workspace_id` IS NULL;--> statement-breakpoint
UPDATE `agrohub_fields` SET `workspace_id` = (SELECT `workspace_id` FROM `agrohub_farms` WHERE `agrohub_farms`.`id` = `agrohub_fields`.`farm_id`) WHERE `workspace_id` IS NULL;--> statement-breakpoint
UPDATE `agrohub_assignments` SET `workspace_id` = (SELECT `agrohub_farms`.`workspace_id` FROM `agrohub_fields` JOIN `agrohub_farms` ON `agrohub_farms`.`id` = `agrohub_fields`.`farm_id` WHERE `agrohub_fields`.`id` = `agrohub_assignments`.`field_id`) WHERE `workspace_id` IS NULL;--> statement-breakpoint
UPDATE `agrohub_user_permissions` SET `workspace_id` = (SELECT `workspace_id` FROM `agrohub_farms` WHERE `agrohub_farms`.`id` = `agrohub_user_permissions`.`farm_id`) WHERE `workspace_id` IS NULL;--> statement-breakpoint
UPDATE `agrohub_occurrences` SET `workspace_id` = (SELECT `workspace_id` FROM `agrohub_farms` WHERE `agrohub_farms`.`id` = `agrohub_occurrences`.`farm_id`) WHERE `workspace_id` IS NULL;--> statement-breakpoint
UPDATE `agrohub_photos` SET `workspace_id` = (SELECT `agrohub_occurrences`.`workspace_id` FROM `agrohub_occurrences` WHERE `agrohub_occurrences`.`id` = `agrohub_photos`.`occurrence_id`) WHERE `workspace_id` IS NULL;--> statement-breakpoint
UPDATE `agrohub_references` SET `workspace_id` = (SELECT `workspace_id` FROM `agrohub_users` WHERE `agrohub_users`.`id` = `agrohub_references`.`user_id`) WHERE `workspace_id` IS NULL;--> statement-breakpoint
UPDATE `agrohub_treatments` SET `workspace_id` = (SELECT `workspace_id` FROM `agrohub_farms` WHERE `agrohub_farms`.`id` = `agrohub_treatments`.`farm_id`) WHERE `workspace_id` IS NULL;--> statement-breakpoint
UPDATE `agrohub_finance_entries` SET `workspace_id` = (SELECT `workspace_id` FROM `agrohub_farms` WHERE `agrohub_farms`.`id` = `agrohub_finance_entries`.`farm_id`) WHERE `workspace_id` IS NULL;--> statement-breakpoint
UPDATE `agrohub_seasons` SET `workspace_id` = (SELECT `workspace_id` FROM `agrohub_farms` WHERE `agrohub_farms`.`id` = `agrohub_seasons`.`farm_id`) WHERE `workspace_id` IS NULL;--> statement-breakpoint
UPDATE `agrohub_harvests` SET `workspace_id` = (SELECT `workspace_id` FROM `agrohub_farms` WHERE `agrohub_farms`.`id` = `agrohub_harvests`.`farm_id`) WHERE `workspace_id` IS NULL;--> statement-breakpoint
UPDATE `agrohub_tasks` SET `workspace_id` = (SELECT `workspace_id` FROM `agrohub_farms` WHERE `agrohub_farms`.`id` = `agrohub_tasks`.`farm_id`) WHERE `workspace_id` IS NULL;--> statement-breakpoint
UPDATE `agrohub_audit` SET `workspace_id` = (SELECT `workspace_id` FROM `agrohub_farms` WHERE `agrohub_farms`.`id` = `agrohub_audit`.`farm_id`) WHERE `workspace_id` IS NULL;--> statement-breakpoint
UPDATE `agrohub_sessions` SET `workspace_id` = (SELECT `workspace_id` FROM `agrohub_users` WHERE `agrohub_users`.`id` = `agrohub_sessions`.`user_id`) WHERE `workspace_id` IS NULL;--> statement-breakpoint

-- Compatibility triggers populate workspace scope for existing API inserts.
CREATE TRIGGER `agrohub_farm_workspace_after_insert` AFTER INSERT ON `agrohub_farms` WHEN NEW.`workspace_id` IS NULL BEGIN
  INSERT INTO `agrohub_workspaces` (`id`, `name`, `created_by`, `created_at`) VALUES (NEW.`id`, NEW.`name`, NEW.`created_by`, NEW.`created_at`);
  UPDATE `agrohub_farms` SET `workspace_id` = NEW.`id` WHERE `id` = NEW.`id`;
  UPDATE `agrohub_users` SET `workspace_id` = NEW.`id` WHERE `id` = NEW.`created_by` AND `workspace_id` IS NULL;
END;--> statement-breakpoint
CREATE TRIGGER `agrohub_user_workspace_after_insert` AFTER INSERT ON `agrohub_users` WHEN NEW.`workspace_id` IS NULL AND NEW.`farm_id` IS NOT NULL BEGIN
  UPDATE `agrohub_users` SET `workspace_id` = (SELECT `workspace_id` FROM `agrohub_farms` WHERE `id` = NEW.`farm_id`) WHERE `id` = NEW.`id`;
END;--> statement-breakpoint
CREATE TRIGGER `agrohub_fields_workspace_after_insert` AFTER INSERT ON `agrohub_fields` WHEN NEW.`workspace_id` IS NULL BEGIN UPDATE `agrohub_fields` SET `workspace_id` = (SELECT `workspace_id` FROM `agrohub_farms` WHERE `id` = NEW.`farm_id`) WHERE `id` = NEW.`id`; END;--> statement-breakpoint
CREATE TRIGGER `agrohub_assignments_workspace_after_insert` AFTER INSERT ON `agrohub_assignments` WHEN NEW.`workspace_id` IS NULL BEGIN UPDATE `agrohub_assignments` SET `workspace_id` = (SELECT `workspace_id` FROM `agrohub_fields` WHERE `id` = NEW.`field_id`) WHERE `id` = NEW.`id`; END;--> statement-breakpoint
CREATE TRIGGER `agrohub_permissions_workspace_after_insert` AFTER INSERT ON `agrohub_user_permissions` WHEN NEW.`workspace_id` IS NULL BEGIN UPDATE `agrohub_user_permissions` SET `workspace_id` = (SELECT `workspace_id` FROM `agrohub_farms` WHERE `id` = NEW.`farm_id`) WHERE `id` = NEW.`id`; END;--> statement-breakpoint
CREATE TRIGGER `agrohub_occurrences_workspace_after_insert` AFTER INSERT ON `agrohub_occurrences` WHEN NEW.`workspace_id` IS NULL BEGIN UPDATE `agrohub_occurrences` SET `workspace_id` = (SELECT `workspace_id` FROM `agrohub_farms` WHERE `id` = NEW.`farm_id`) WHERE `id` = NEW.`id`; END;--> statement-breakpoint
CREATE TRIGGER `agrohub_photos_workspace_after_insert` AFTER INSERT ON `agrohub_photos` WHEN NEW.`workspace_id` IS NULL BEGIN UPDATE `agrohub_photos` SET `workspace_id` = (SELECT `workspace_id` FROM `agrohub_occurrences` WHERE `id` = NEW.`occurrence_id`) WHERE `id` = NEW.`id`; END;--> statement-breakpoint
CREATE TRIGGER `agrohub_references_workspace_after_insert` AFTER INSERT ON `agrohub_references` WHEN NEW.`workspace_id` IS NULL BEGIN UPDATE `agrohub_references` SET `workspace_id` = (SELECT `workspace_id` FROM `agrohub_users` WHERE `id` = NEW.`user_id`) WHERE `id` = NEW.`id`; END;--> statement-breakpoint
CREATE TRIGGER `agrohub_treatments_workspace_after_insert` AFTER INSERT ON `agrohub_treatments` WHEN NEW.`workspace_id` IS NULL BEGIN UPDATE `agrohub_treatments` SET `workspace_id` = (SELECT `workspace_id` FROM `agrohub_farms` WHERE `id` = NEW.`farm_id`) WHERE `id` = NEW.`id`; END;--> statement-breakpoint
CREATE TRIGGER `agrohub_finance_workspace_after_insert` AFTER INSERT ON `agrohub_finance_entries` WHEN NEW.`workspace_id` IS NULL BEGIN UPDATE `agrohub_finance_entries` SET `workspace_id` = (SELECT `workspace_id` FROM `agrohub_farms` WHERE `id` = NEW.`farm_id`) WHERE `id` = NEW.`id`; END;--> statement-breakpoint
CREATE TRIGGER `agrohub_seasons_workspace_after_insert` AFTER INSERT ON `agrohub_seasons` WHEN NEW.`workspace_id` IS NULL BEGIN UPDATE `agrohub_seasons` SET `workspace_id` = (SELECT `workspace_id` FROM `agrohub_farms` WHERE `id` = NEW.`farm_id`) WHERE `id` = NEW.`id`; END;--> statement-breakpoint
CREATE TRIGGER `agrohub_harvests_workspace_after_insert` AFTER INSERT ON `agrohub_harvests` WHEN NEW.`workspace_id` IS NULL BEGIN UPDATE `agrohub_harvests` SET `workspace_id` = (SELECT `workspace_id` FROM `agrohub_farms` WHERE `id` = NEW.`farm_id`) WHERE `id` = NEW.`id`; END;--> statement-breakpoint
CREATE TRIGGER `agrohub_tasks_workspace_after_insert` AFTER INSERT ON `agrohub_tasks` WHEN NEW.`workspace_id` IS NULL BEGIN UPDATE `agrohub_tasks` SET `workspace_id` = (SELECT `workspace_id` FROM `agrohub_farms` WHERE `id` = NEW.`farm_id`) WHERE `id` = NEW.`id`; END;--> statement-breakpoint
CREATE TRIGGER `agrohub_audit_workspace_after_insert` AFTER INSERT ON `agrohub_audit` WHEN NEW.`workspace_id` IS NULL BEGIN UPDATE `agrohub_audit` SET `workspace_id` = (SELECT `workspace_id` FROM `agrohub_farms` WHERE `id` = NEW.`farm_id`) WHERE `id` = NEW.`id`; END;--> statement-breakpoint
CREATE TRIGGER `agrohub_session_workspace_after_insert` AFTER INSERT ON `agrohub_sessions` WHEN NEW.`workspace_id` IS NULL BEGIN UPDATE `agrohub_sessions` SET `workspace_id` = (SELECT `workspace_id` FROM `agrohub_users` WHERE `id` = NEW.`user_id`) WHERE `token_hash` = NEW.`token_hash`; END;
