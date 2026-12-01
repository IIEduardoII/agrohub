CREATE TABLE `agrohub_memberships` (
	`user_id` text NOT NULL,
	`workspace_id` text NOT NULL,
	`role` text NOT NULL,
	`default_farm_id` text,
	`joined_by` text NOT NULL,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`user_id`, `workspace_id`),
	FOREIGN KEY (`user_id`) REFERENCES `agrohub_users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`workspace_id`) REFERENCES `agrohub_workspaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`default_farm_id`) REFERENCES `agrohub_farms`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`joined_by`) REFERENCES `agrohub_users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `agro_membership_workspace_idx` ON `agrohub_memberships` (`workspace_id`);--> statement-breakpoint
ALTER TABLE `agrohub_sessions` ADD `farm_id` text REFERENCES agrohub_farms(id);
--> statement-breakpoint
-- Existing single-workspace accounts become members of their current workspace.
INSERT INTO `agrohub_memberships` (`user_id`, `workspace_id`, `role`, `default_farm_id`, `joined_by`, `created_at`)
SELECT `id`, `workspace_id`, `role`, `farm_id`, `id`, `created_at` FROM `agrohub_users` WHERE `workspace_id` IS NOT NULL;
--> statement-breakpoint
UPDATE `agrohub_sessions` SET `farm_id` = (SELECT `farm_id` FROM `agrohub_users` WHERE `agrohub_users`.`id` = `agrohub_sessions`.`user_id`) WHERE `farm_id` IS NULL;
--> statement-breakpoint
-- Keep legacy user inserts (including the first-owner bootstrap) represented as memberships.
CREATE TRIGGER `agrohub_membership_after_user_insert` AFTER INSERT ON `agrohub_users` WHEN NEW.`workspace_id` IS NOT NULL BEGIN
  INSERT INTO `agrohub_memberships` (`user_id`, `workspace_id`, `role`, `default_farm_id`, `joined_by`, `created_at`)
  VALUES (NEW.`id`, NEW.`workspace_id`, NEW.`role`, NEW.`farm_id`, NEW.`id`, NEW.`created_at`)
  ON CONFLICT (`user_id`, `workspace_id`) DO UPDATE SET `role` = excluded.`role`, `default_farm_id` = COALESCE(excluded.`default_farm_id`, `agrohub_memberships`.`default_farm_id`);
END;
--> statement-breakpoint
CREATE TRIGGER `agrohub_membership_after_user_scope_update` AFTER UPDATE OF `workspace_id`, `role`, `farm_id` ON `agrohub_users` WHEN NEW.`workspace_id` IS NOT NULL BEGIN
  INSERT INTO `agrohub_memberships` (`user_id`, `workspace_id`, `role`, `default_farm_id`, `joined_by`, `created_at`)
  VALUES (NEW.`id`, NEW.`workspace_id`, NEW.`role`, NEW.`farm_id`, NEW.`id`, NEW.`created_at`)
  ON CONFLICT (`user_id`, `workspace_id`) DO UPDATE SET `role` = excluded.`role`, `default_farm_id` = COALESCE(excluded.`default_farm_id`, `agrohub_memberships`.`default_farm_id`);
END;
