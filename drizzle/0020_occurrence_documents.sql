CREATE TABLE `agro_occurrence_documents` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`occurrence_id` text NOT NULL,
	`object_key` text NOT NULL,
	`display_name` text NOT NULL,
	`size_bytes` integer NOT NULL,
	`sha256` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `agrohub_workspaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`occurrence_id`) REFERENCES `agrohub_occurrences`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `agro_occurrence_documents_object_key_unique` ON `agro_occurrence_documents` (`object_key`);--> statement-breakpoint
CREATE INDEX `agro_occurrence_documents_occurrence_idx` ON `agro_occurrence_documents` (`occurrence_id`);