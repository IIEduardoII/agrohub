CREATE TABLE `agrohub_workspace_ownership` (
	`workspace_id` text PRIMARY KEY NOT NULL,
	`primary_owner_id` text NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `agrohub_workspaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`primary_owner_id`) REFERENCES `agrohub_users`(`id`) ON UPDATE no action ON DELETE restrict
);
--> statement-breakpoint
-- Backfill only workspaces with an existing owner membership. Prefer the creator
-- when that person is still an owner, otherwise choose a deterministic owner.
INSERT INTO `agrohub_workspace_ownership` (`workspace_id`, `primary_owner_id`, `updated_at`)
SELECT w.`id`,
  COALESCE(
    (SELECT m.`user_id` FROM `agrohub_memberships` m WHERE m.`workspace_id` = w.`id` AND m.`role` = 'owner' AND m.`user_id` = w.`created_by` LIMIT 1),
    (SELECT MIN(m.`user_id`) FROM `agrohub_memberships` m WHERE m.`workspace_id` = w.`id` AND m.`role` = 'owner')
  ),
  w.`created_at`
FROM `agrohub_workspaces` w
WHERE EXISTS (SELECT 1 FROM `agrohub_memberships` m WHERE m.`workspace_id` = w.`id` AND m.`role` = 'owner');
