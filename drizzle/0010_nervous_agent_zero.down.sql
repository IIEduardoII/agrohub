-- Rollback manual: preserva lançamentos, mas remove vínculo com safra e estado de edição/estorno.
DROP INDEX IF EXISTS `agro_finance_season_idx`;
ALTER TABLE `agrohub_finance_entries` DROP COLUMN `void_reason`;
ALTER TABLE `agrohub_finance_entries` DROP COLUMN `voided_at`;
ALTER TABLE `agrohub_finance_entries` DROP COLUMN `updated_at`;
ALTER TABLE `agrohub_finance_entries` DROP COLUMN `season_id`;
