-- Rollback manual da migration de safras e colheitas. Os registros destas tabelas serão removidos.
-- Faça e valide um backup antes de executar este rollback.
DROP INDEX IF EXISTS `agro_harvests_field_idx`;
DROP INDEX IF EXISTS `agro_harvests_season_idx`;
DROP TABLE IF EXISTS `agrohub_harvests`;
DROP INDEX IF EXISTS `agro_seasons_field_idx`;
DROP INDEX IF EXISTS `agro_seasons_farm_idx`;
DROP TABLE IF EXISTS `agrohub_seasons`;
