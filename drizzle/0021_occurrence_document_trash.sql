ALTER TABLE `agro_occurrence_documents` ADD `deleted_at` integer;--> statement-breakpoint
CREATE INDEX `agro_occurrence_documents_deleted_idx` ON `agro_occurrence_documents` (`deleted_at`);