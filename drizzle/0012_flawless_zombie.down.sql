DROP INDEX IF EXISTS `agro_tasks_repeat_group_idx`;
DROP INDEX IF EXISTS `agro_tasks_repeat_occurrence_unique_idx`;
ALTER TABLE `agrohub_tasks` DROP COLUMN `repeat_count`;
ALTER TABLE `agrohub_tasks` DROP COLUMN `repeat_index`;
ALTER TABLE `agrohub_tasks` DROP COLUMN `repeat_rule`;
ALTER TABLE `agrohub_tasks` DROP COLUMN `repeat_group_id`;
