-- Rollback manual da migration de tarefas. Os registros desta tabela serão removidos.
-- Faça e valide um backup antes de executar este rollback.
DROP INDEX IF EXISTS `agro_tasks_assigned_idx`;
DROP INDEX IF EXISTS `agro_tasks_field_idx`;
DROP INDEX IF EXISTS `agro_tasks_farm_idx`;
DROP TABLE IF EXISTS `agrohub_tasks`;
