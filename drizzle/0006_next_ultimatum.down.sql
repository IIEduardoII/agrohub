-- Removes membership and session scoping while retaining accounts, workspaces and farm data.
DROP TRIGGER IF EXISTS agrohub_membership_after_user_insert;
DROP TRIGGER IF EXISTS agrohub_membership_after_user_scope_update;
DROP INDEX IF EXISTS agro_membership_workspace_idx;
DROP TABLE IF EXISTS agrohub_memberships;
ALTER TABLE agrohub_sessions DROP COLUMN farm_id;
