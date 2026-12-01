-- Drop metadata only. Preserve the upload directory until documents have been backed up or intentionally removed.
DROP INDEX IF EXISTS `agro_occurrence_documents_occurrence_idx`;
DROP INDEX IF EXISTS `agro_occurrence_documents_object_key_unique`;
DROP TABLE IF EXISTS `agro_occurrence_documents`;
