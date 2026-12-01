CREATE TABLE `agrohub_invitations` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`farm_id` text NOT NULL,
	`email` text NOT NULL,
	`role` text NOT NULL,
	`token_hash` text,
	`expires_at` integer NOT NULL,
	`created_by` text NOT NULL,
	`created_at` integer NOT NULL,
	`last_sent_at` integer NOT NULL,
	`accepted_at` integer,
	`revoked_at` integer,
	FOREIGN KEY (`workspace_id`) REFERENCES `agrohub_workspaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`farm_id`) REFERENCES `agrohub_farms`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`created_by`) REFERENCES `agrohub_users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `agro_invite_token_hash_idx` ON `agrohub_invitations` (`token_hash`);--> statement-breakpoint
CREATE UNIQUE INDEX `agro_invite_workspace_email_active_idx` ON `agrohub_invitations` (`workspace_id`,`email`) WHERE "agrohub_invitations"."accepted_at" IS NULL AND "agrohub_invitations"."revoked_at" IS NULL;--> statement-breakpoint
CREATE INDEX `agro_invite_workspace_expiry_idx` ON `agrohub_invitations` (`workspace_id`,`expires_at`);