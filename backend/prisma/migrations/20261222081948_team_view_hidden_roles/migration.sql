-- Replace the single team_view_tab_enabled boolean with a per-role list of
-- which roles currently have Team View hidden, preserving the existing
-- value's meaning: false (hidden from everyone) becomes every eligible
-- role listed; true (visible to everyone, the default) becomes an empty
-- list.
ALTER TABLE "projects" ADD COLUMN "team_view_hidden_roles" TEXT[] NOT NULL DEFAULT '{}';

UPDATE "projects"
SET "team_view_hidden_roles" = ARRAY['admin', 'project_lead', 'casu_lead', 'group_anchor', 'casu_anchor']
WHERE "team_view_tab_enabled" = false;

ALTER TABLE "projects" DROP COLUMN "team_view_tab_enabled";
