import { Router } from "express";
import { authenticate, requireRole } from "../middleware/auth.js";
import { ROLES } from "../utils/roles.js";
import {
  heatmap,
  sapaDistribution,
  quadrant,
  parameterAlignment,
  parameterAlignmentTrend,
  teamTags,
  teamTagTrend,
  teamFocusSuggestions,
  teamTrajectory,
  rankings,
  fieldStandings,
  fieldMemberRankings,
  hallOfRecognition,
  peerTrend,
  dashboardSignals,
  analyticsCardSettings,
  recognitionCelebration,
  individualTraits,
  casuFeedback,
  recoveryAfterDip,
  completionTrend,
  identicalMutualFeedback,
} from "../controllers/analytics.controller.js";

const router = Router();

// ?weeks=1,2,3 — one week for that week's numbers, several (including
// "Cumulative") for an all-time combined view — see requireAggregateAccess.
router.get("/heatmap", authenticate, heatmap);
router.get("/sapa", authenticate, sapaDistribution);
router.get("/quadrant", authenticate, quadrant);
router.get("/parameter-alignment", authenticate, parameterAlignment);
router.get("/parameter-alignment-trend", authenticate, parameterAlignmentTrend);
router.get("/team-tags", authenticate, teamTags);
router.get("/team-tag-trend", authenticate, teamTagTrend);
router.get("/team-focus-suggestions", authenticate, teamFocusSuggestions);
router.get("/team-trajectory", authenticate, teamTrajectory);
router.get("/rankings", authenticate, rankings);
router.get("/field-standings", authenticate, fieldStandings);
router.get("/field-members", authenticate, fieldMemberRankings);
router.get("/hall-of-recognition", authenticate, hallOfRecognition);
router.get("/peer-trend/:userId", authenticate, peerTrend);
router.get("/dashboard-signals", authenticate, requireRole(ROLES.ADMIN), dashboardSignals);
router.get("/card-settings", authenticate, analyticsCardSettings);
router.get("/recognition-celebration", authenticate, recognitionCelebration);
router.get("/individual-traits", authenticate, individualTraits);
router.get("/casu-feedback", authenticate, casuFeedback);
router.get("/recovery-after-dip", authenticate, recoveryAfterDip);
router.get("/completion-trend", authenticate, completionTrend);
router.get("/identical-mutual-feedback", authenticate, identicalMutualFeedback);

export default router;
