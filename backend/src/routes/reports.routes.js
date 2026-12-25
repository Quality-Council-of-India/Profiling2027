import { Router } from "express";
import { authenticate, requireRole } from "../middleware/auth.js";
import { ROLES } from "../utils/roles.js";
import { generate, list, download, diff, remove, removeAll } from "../controllers/reports.controller.js";

const router = Router();

router.post("/generate", authenticate, requireRole(ROLES.ADMIN), generate);
router.get("/", authenticate, requireRole(ROLES.ADMIN), list);
router.get("/:id/download", authenticate, requireRole(ROLES.ADMIN), download);
router.get("/:id/diff", authenticate, requireRole(ROLES.ADMIN), diff);
router.delete("/:id", authenticate, requireRole(ROLES.ADMIN), remove);
router.delete("/", authenticate, requireRole(ROLES.ADMIN), removeAll);

export default router;
