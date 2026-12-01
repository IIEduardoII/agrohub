DROP INDEX IF EXISTS `agro_occurrence_documents_deleted_idx`;
ALTER TABLE `agro_occurrence_documents` DROP COLUMN `deleted_at`;
