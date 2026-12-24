-- AlterTable
ALTER TABLE "projects" ADD COLUMN     "analytics_card_casu_feedback_enabled" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "analytics_card_completion_trend_enabled" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "analytics_card_identical_mutual_feedback_enabled" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "analytics_card_individual_traits_enabled" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "analytics_card_recovery_after_dip_enabled" BOOLEAN NOT NULL DEFAULT true;
