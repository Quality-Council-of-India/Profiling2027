-- AlterTable
ALTER TABLE "projects" ADD COLUMN     "dashboard_attention_signals_enabled" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "team_view_tab_enabled" BOOLEAN NOT NULL DEFAULT true;
