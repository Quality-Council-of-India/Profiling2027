import { prisma } from "../utils/prisma.js";
import { canViewUser, teamViewFilter, teamViewMatches, isPeerDataLocked, getLockedOpenWeekIds } from "../services/access.js";
import { getSubjectiveSummary } from "../services/evaluations.js";
import { PARAM_FIELDS } from "../utils/constants.js";

function redactComputedPeerFields(computed) {
  if (!computed) return computed;
  const redacted = { ...computed, total_peer: null, sapa_factor: null };
  for (const { key } of PARAM_FIELDS) redacted[`${key}_peer`] = null;
  return redacted;
}

export async function getUserWeekScore(req, res) {
  const userId = Number(req.params.userId);
  const weekId = Number(req.params.weekId);

  const target = await prisma.user.findFirst({
    where: { id: userId, project_id: req.user.project_id },
  });
  if (!target) return res.status(404).json({ error: "User not found" });
  if (!canViewUser(req.user, target)) {
    return res.status(403).json({ error: "You cannot view this user's scores" });
  }

  const [week, computed, subjective] = await Promise.all([
    prisma.week.findFirst({ where: { id: weekId, project_id: req.user.project_id } }),
    prisma.computedScore.findUnique({
      where: { week_id_user_id: { week_id: weekId, user_id: userId } },
    }),
    getSubjectiveSummary(weekId, userId),
  ]);
  if (!week) return res.status(404).json({ error: "Week not found" });

  const peerDataLocked = req.user.id === userId && (await isPeerDataLocked(userId, weekId, week.status));

  res.json({
    week,
    user: { id: target.id, name: target.name, role: target.role, field: target.field },
    computed: peerDataLocked ? redactComputedPeerFields(computed) : computed || null,
    subjective: peerDataLocked ? { ...subjective, peer: null } : subjective,
    peerDataLocked,
  });
}

export async function getUserTrend(req, res) {
  const userId = Number(req.params.userId);

  const target = await prisma.user.findFirst({
    where: { id: userId, project_id: req.user.project_id },
  });
  if (!target) return res.status(404).json({ error: "User not found" });
  if (!canViewUser(req.user, target)) {
    return res.status(403).json({ error: "You cannot view this user's scores" });
  }

  const scores = await prisma.computedScore.findMany({
    where: { user_id: userId, week: { project_id: req.user.project_id } },
    include: { week: true },
    orderBy: { week: { week_number: "asc" } },
  });

  // Only an open week can still be gamed (see isPeerDataLocked in
  // services/access.js) — and only when the caller is looking at their own
  // trend line.
  const openWeekIds = scores.filter((s) => s.week.status === "open").map((s) => s.week_id);
  const lockedWeekIds = req.user.id === userId ? await getLockedOpenWeekIds(userId, openWeekIds) : new Set();

  res.json({
    user: { id: target.id, name: target.name, role: target.role, field: target.field },
    trend: scores.map((s) => {
      const peerDataLocked = lockedWeekIds.has(s.week_id);
      const row = { week: s.week.label, week_number: s.week.week_number, peerDataLocked };
      for (const p of PARAM_FIELDS) {
        row[`${p.key}_self`] = s[`${p.key}_self`];
        row[`${p.key}_peer`] = peerDataLocked ? null : s[`${p.key}_peer`];
      }
      row.total_self = s.total_self;
      row.total_peer = peerDataLocked ? null : s.total_peer;
      row.peer_count = s.peer_count;
      row.expected_peer_count = s.expected_peer_count;
      row.sapa_factor = peerDataLocked ? null : s.sapa_factor;
      return row;
    }),
  });
}

/**
 * Team View — §Team View tab. Membership is derived entirely from the
 * requester's own role (see teamViewFilter), not a field the client picks:
 * a Group Anchor automatically sees their field's Profilers, a Project
 * Lead automatically sees every Profiler + Group Anchor + the other
 * Project Lead(s), and so on up the hierarchy.
 */
/**
 * Multi-week history of a person's own Self-Evaluation (Part II subjective
 * answers) — trajectory, strengths/weakness tags, and improvement plan for
 * every week they've submitted one. Complements getUserTrend (Part I
 * quantitative scores only) in Analytics.
 */
export async function getUserSelfEvalHistory(req, res) {
  const userId = Number(req.params.userId);

  const target = await prisma.user.findFirst({
    where: { id: userId, project_id: req.user.project_id },
  });
  if (!target) return res.status(404).json({ error: "User not found" });
  if (!canViewUser(req.user, target)) {
    return res.status(403).json({ error: "You cannot view this user's scores" });
  }

  const evaluations = await prisma.evaluation.findMany({
    where: { evaluator_id: userId, evaluatee_id: userId, eval_type: "self", week: { project_id: req.user.project_id } },
    include: { week: true },
    orderBy: { week: { week_number: "asc" } },
  });

  res.json({
    history: evaluations.map((e) => ({
      week: { id: e.week.id, label: e.week.label, week_number: e.week.week_number },
      trajectory: e.trajectory,
      strengths_tags: e.strengths_tags,
      weakness_tags: e.weakness_tags,
      strengths_other_text: e.strengths_other_text,
      weakness_other_text: e.weakness_other_text,
      improvement_suggestion: e.improvement_suggestion,
    })),
  });
}

export async function getTeamScores(req, res) {
  const weekId = Number(req.params.weekId);

  // Role-only check ("does this role have a Team View at all") — doesn't
  // depend on field, so it's safe to run before we know the week's status.
  if (!teamViewFilter(req.user)) {
    return res.status(403).json({ error: "Your role does not have a Team View" });
  }

  // Per-role visibility switch (e.g. before a client demo) — the Master
  // Admin isn't exempted from this one, since the whole point is to be
  // able to hide it from their own account too, with the account on
  // screen for the demo.
  const project = await prisma.project.findFirst({ where: { id: req.user.project_id } });
  if (project.team_view_hidden_roles.includes(req.user.role)) {
    return res.status(403).json({ error: "Team View is currently hidden for your role" });
  }

  const week = await prisma.week.findFirst({
    where: { id: weekId, project_id: req.user.project_id },
  });
  if (!week) return res.status(404).json({ error: "Week not found" });

  let members;
  if (week.status === "closed") {
    // A later reshuffle shouldn't change who shows up in an already-closed
    // week's Team View, or relabel them under a field they didn't have back
    // then — base both the requester's own field and every candidate
    // member's field on that week's frozen ComputedScore snapshot (see
    // teamViewMatches), not today's live roster.
    const scores = await prisma.computedScore.findMany({
      where: { week_id: weekId, user: { project_id: req.user.project_id, role: { not: "admin" } } },
      include: { user: { select: { id: true, name: true, role: true, field: true } } },
    });
    const requesterScore = scores.find((s) => s.user.id === req.user.id);
    const requester = { ...req.user, field: requesterScore?.field ?? req.user.field };

    members = scores
      .map((s) => ({ id: s.user.id, name: s.user.name, role: s.user.role, field: s.field ?? s.user.field, computed: s }))
      .filter((m) => teamViewMatches(requester, m))
      .sort(
        (a, b) => (a.field || "").localeCompare(b.field || "") || a.role.localeCompare(b.role) || a.name.localeCompare(b.name)
      );
  } else {
    const filter = teamViewFilter(req.user);
    const users = await prisma.user.findMany({
      where: { project_id: req.user.project_id, is_active: true, ...filter },
      include: { computedScores: { where: { week_id: weekId } } },
      orderBy: [{ field: "asc" }, { role: "asc" }, { name: "asc" }],
    });
    members = users.map((u) => ({
      id: u.id,
      name: u.name,
      role: u.role,
      field: u.field,
      computed: u.computedScores[0] || null,
    }));
  }

  res.json({ week, members });
}
