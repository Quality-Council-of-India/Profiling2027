import { z } from "zod";
import { prisma } from "../utils/prisma.js";
import { getPendingForUserWeek } from "../services/evaluations.js";
import { computeScoresForUserWeek } from "../services/scoreEngine.js";
import { MAX_TAGS_PER_CATEGORY } from "../utils/constants.js";

const submitSchema = z.object({
  week_id: z.number().int(),
  evaluatee_id: z.number().int(),
  eval_type: z.enum(["self", "peer"]),
  ownership_discipline: z.number().int().min(1).max(7),
  team_spirit: z.number().int().min(1).max(7),
  communication_clarity: z.number().int().min(1).max(7),
  domain_knowledge: z.number().int().min(1).max(7),
  timeliness_throughput: z.number().int().min(1).max(7),
  work_quality: z.number().int().min(1).max(7),
  problem_solving_initiative: z.number().int().min(1).max(7),
  // +1 headroom for "Others", which doesn't count toward the normal cap —
  // enforced precisely (excluding "Others") after parsing, below.
  strengths_tags: z.array(z.string()).min(1, "Select at least one Strength").max(MAX_TAGS_PER_CATEGORY + 1),
  weakness_tags: z.array(z.string()).min(1, "Select at least one Area of Improvement").max(MAX_TAGS_PER_CATEGORY + 1),
  strengths_other_text: z.string().trim().max(200).optional(),
  weakness_other_text: z.string().trim().max(200).optional(),
  improvement_suggestion: z.string().trim().min(1, "The improvement suggestion is required"),
  trajectory: z.enum(["improved", "stayed_same", "declined", "not_applicable"]),
});

export async function submitEvaluation(req, res, next) {
  try {
    const body = submitSchema.parse(req.body);

    // "None" is a valid "nothing to flag" choice, but mutually exclusive
    // with every other tag (including "Others") — it's an honest "there
    // isn't one," not one pick among several.
    if (body.strengths_tags.includes("None") && body.strengths_tags.length > 1) {
      return res.status(400).json({ error: 'Select either "None" or specific Strength tags, not both' });
    }
    if (body.weakness_tags.includes("None") && body.weakness_tags.length > 1) {
      return res.status(400).json({ error: 'Select either "None" or specific Area of Improvement tags, not both' });
    }

    // "Others" is exempt from the normal 3-tag cap, so the array's own max
    // (above) only bounds the total — check the capped tags separately here,
    // and require the free-text detail whenever "Others" is selected.
    if (body.strengths_tags.filter((t) => t !== "Others" && t !== "None").length > MAX_TAGS_PER_CATEGORY) {
      return res.status(400).json({ error: `Select at most ${MAX_TAGS_PER_CATEGORY} Strength tags (not counting "Others")` });
    }
    if (body.weakness_tags.filter((t) => t !== "Others" && t !== "None").length > MAX_TAGS_PER_CATEGORY) {
      return res.status(400).json({ error: `Select at most ${MAX_TAGS_PER_CATEGORY} Area of Improvement tags (not counting "Others")` });
    }
    if (body.strengths_tags.includes("Others") && !body.strengths_other_text?.trim()) {
      return res.status(400).json({ error: "Describe the \"Others\" strength" });
    }
    if (body.weakness_tags.includes("Others") && !body.weakness_other_text?.trim()) {
      return res.status(400).json({ error: "Describe the \"Others\" area of improvement" });
    }
    const strengths_other_text = body.strengths_tags.includes("Others") ? body.strengths_other_text.trim() : null;
    const weakness_other_text = body.weakness_tags.includes("Others") ? body.weakness_other_text.trim() : null;

    const week = await prisma.week.findFirst({
      where: { id: body.week_id, project_id: req.user.project_id },
    });
    if (!week) return res.status(404).json({ error: "Week not found" });
    if (week.status !== "open") {
      return res.status(400).json({ error: `Week ${week.label} is not open for submissions` });
    }

    // Self-evaluations are always about the submitter — the evaluatee is
    // forced server-side regardless of what the client sends.
    const evaluateeId = body.eval_type === "self" ? req.user.id : body.evaluatee_id;

    if (body.eval_type === "peer") {
      if (evaluateeId === req.user.id) {
        return res.status(400).json({ error: "Cannot submit a peer evaluation for yourself" });
      }
      const mapping = await prisma.peerMapping.findFirst({
        where: { evaluator_id: req.user.id, evaluatee_id: evaluateeId },
      });
      if (!mapping) {
        return res.status(403).json({ error: "This person is not in your peer-evaluation mapping" });
      }
    }

    const uniqueWhere = {
      week_id_evaluator_id_evaluatee_id_eval_type: {
        week_id: body.week_id,
        evaluator_id: req.user.id,
        evaluatee_id: evaluateeId,
        eval_type: body.eval_type,
      },
    };

    // Every submission locks itself immediately — a second attempt is
    // rejected unless an Admin has explicitly unlocked this exact row for
    // a correction (locked=false), in which case this write re-locks it.
    const existing = await prisma.evaluation.findUnique({ where: uniqueWhere });
    if (existing?.locked) {
      return res.status(403).json({
        error: "This evaluation has already been submitted and is locked. Ask an Admin to unlock it if you need to make a correction.",
      });
    }

    const evaluation = await prisma.evaluation.upsert({
      where: uniqueWhere,
      create: {
        week_id: body.week_id,
        evaluator_id: req.user.id,
        evaluatee_id: evaluateeId,
        eval_type: body.eval_type,
        ownership_discipline: body.ownership_discipline,
        team_spirit: body.team_spirit,
        communication_clarity: body.communication_clarity,
        domain_knowledge: body.domain_knowledge,
        timeliness_throughput: body.timeliness_throughput,
        work_quality: body.work_quality,
        problem_solving_initiative: body.problem_solving_initiative,
        strengths_tags: body.strengths_tags,
        weakness_tags: body.weakness_tags,
        strengths_other_text,
        weakness_other_text,
        improvement_suggestion: body.improvement_suggestion,
        trajectory: body.trajectory,
        locked: true,
      },
      update: {
        ownership_discipline: body.ownership_discipline,
        team_spirit: body.team_spirit,
        communication_clarity: body.communication_clarity,
        domain_knowledge: body.domain_knowledge,
        timeliness_throughput: body.timeliness_throughput,
        work_quality: body.work_quality,
        problem_solving_initiative: body.problem_solving_initiative,
        strengths_tags: body.strengths_tags,
        weakness_tags: body.weakness_tags,
        strengths_other_text,
        weakness_other_text,
        improvement_suggestion: body.improvement_suggestion,
        trajectory: body.trajectory,
        submitted_at: new Date(),
        locked: true,
      },
    });

    // Recompute the evaluatee's scores in real time (§4.2.1 Step 4).
    const computed = await computeScoresForUserWeek(body.week_id, evaluateeId);

    res.status(201).json({ evaluation, computed });
  } catch (err) {
    if (err.name === "ZodError") {
      const message = err.issues?.[0]?.message || "Invalid evaluation payload";
      return res.status(400).json({ error: message, details: err.issues });
    }
    next(err);
  }
}

export async function pendingForCurrentUser(req, res) {
  if (req.user.role === "admin") {
    // Admin (Core Team) monitors the process but doesn't submit
    // self/peer evaluations — excluded from peer_mappings and scoring.
    return res.status(404).json({ error: "Admins do not submit evaluations" });
  }
  const openWeek = await prisma.week.findFirst({
    where: { project_id: req.user.project_id, status: "open" },
  });
  if (!openWeek) {
    return res.status(404).json({ error: "No week is currently open for submissions" });
  }
  const pending = await getPendingForUserWeek(req.user.id, openWeek.id);
  res.json({ week: openWeek, pending });
}
