-- Rollback manual da migration financeira 0001.
-- Este script remove os lançamentos desta tabela. Faça e valide um backup primeiro.
DROP INDEX IF EXISTS `agro_finance_field_idx`;
DROP INDEX IF EXISTS `agro_finance_farm_date_idx`;
DROP TABLE IF EXISTS `agrohub_finance_entries`;
