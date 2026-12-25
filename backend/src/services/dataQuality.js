// Admin-only "Data Quality" review queue — peer evaluation submissions with
// internal signs of being low-effort or self-contradictory, surfaced for a
// human to look at. This never auto-corrects, excludes, or re-weights
// anything in scoring — it's purely a review list, same spirit as the
// existing Trajectory Mismatch feature.

import { prisma } from "../utils/prisma.js";
import { PARAM_FIELDS } from "../utils/constants.js";
import { tokenizeSuggestion, isNonSubstantive } from "./analytics.js";

// Curated pairs of (strength tag, weakness tag) that describe the SAME
// underlying thing from opposite directions — selecting both in one
// submission is a direct self-contradiction, not just two independent
// opinions. Two plausible-looking pairs were deliberately left out after
// checking them against real Week 1-5 submissions — "Is supportive and a
// team player" + "Needs to be more available and responsive to the team",
// and "Takes full ownership of work" + "Needs to maintain better focus and
// discipline at work" — both turned out to describe genuinely compatible,
// real feedback (e.g. a friendly teammate who's slow to reply) rather than
// a contradiction, and including them produced obvious false positives.
const CONTRADICTORY_TAG_PAIRS = [
  ["Manages work efficiently and consistently meets deadlines", "Needs to improve time management and meet deadlines"],
  ["Delivers high-quality work", "Needs to increase attention to detail to improve work quality"],
  ["Communicates clearly and is approachable", "Needs to improve communication skills"],
  ["Has strong project knowledge", "Needs to deepen understanding of project concepts"],
  ["Shows initiative and works proactively", "Needs to take more initiative and work with greater autonomy"],
  ["Receptive to feedback and is a quick learner", "Needs to be more receptive to constructive feedback"],
  ["Good with Excel and other technical skills", "Needs to work on Excel and Analytical skills"],
  ["Adapts well to changing requirements", "Needs to adapt better to changing priorities"],
];

// A perfectly flat score across all 7 DIFFERENT parameters (Ownership &
// Discipline, Team Spirit, Communication & Clarity, Domain Knowledge,
// Timeliness, Work Quality, Problem Solving) reads as "clicked the same
// button 7 times" rather than considered per-parameter judgment — but only
// up to a point. A flat score at the CEILING (6 or 7) is extremely common
// in real data (a real-data check found ~36% of all submissions are a flat
// 6 or 7) and is a perfectly ordinary way to say "excellent across the
// board," so it stays excluded — flagging it would mean flagging over a
// third of all submissions for no real signal. A flat score from 1-5,
// including the floor, is far rarer (~16% of real submissions) and more
// often reads as low-effort, so the whole 1-5 band fires this signal.
const FLAT_SCORE_MAX_VALUE = 5;

// Near the scale's floor/ceiling (out of 49) but claiming the opposite
// direction of travel is a strong, rare signal in real data (0.3% of
// submissions) — someone whose peer just gave them a near-worst-possible
// score isn't plausibly "Improved" relative to whatever came before.
const MISMATCH_LOW_TOTAL = 10;
const MISMATCH_HIGH_TOTAL = 46;

// Same tag SET (order doesn't matter) — "None" counts as a real value to
// match on, same as any other tag: two people both picking "None" in the
// same week is still part of the pattern this signal is looking for, not
// a reason to ignore it.
function sameTagSet(a, b) {
  const sa = new Set(a || []);
  const sb = new Set(b || []);
  if (sa.size !== sb.size) return false;
  for (const t of sa) if (!sb.has(t)) return false;
  return true;
}

function detectSignals(row, mirror) {
  const scores = PARAM_FIELDS.map((p) => row[p.key]);
  const total = scores.reduce((a, b) => a + b, 0);

  const flatScore = new Set(scores).size === 1 && scores[0] <= FLAT_SCORE_MAX_VALUE;

  const strengthTags = new Set(row.strengths_tags);
  const weaknessTags = new Set(row.weakness_tags);
  const contradictoryPair =
    CONTRADICTORY_TAG_PAIRS.find(([s, w]) => strengthTags.has(s) && weaknessTags.has(w)) || null;

  const mismatch =
    (total <= MISMATCH_LOW_TOTAL && row.trajectory === "improved") ||
    (total >= MISMATCH_HIGH_TOTAL && row.trajectory === "declined");

  // "mirror" is the SAME week's evaluation running the other direction
  // (evaluatee evaluating evaluator back) — only ever passed for peer
  // rows (see getDataQualityFlags), since a self-evaluation has no
  // "other direction" to compare against. All 7 scores AND both tag sets
  // matching exactly reads as one evaluation copied from the other (or
  // both copied from somewhere else), not two people who just happen to
  // broadly agree — real independent agreement on a handful of 1-7
  // scores and a couple of tags is unremarkable, but all 9 fields at
  // once is not.
  const identicalMutualFeedback =
    !!mirror &&
    PARAM_FIELDS.every((p) => Number(row[p.key]) === Number(mirror[p.key])) &&
    sameTagSet(row.strengths_tags, mirror.strengths_tags) &&
    sameTagSet(row.weakness_tags, mirror.weakness_tags);

  const text = row.improvement_suggestion;
  const junkSuggestion = !text || isNonSubstantive(tokenizeSuggestion(text));

  return { flatScore, contradictoryPair, mismatch, identicalMutualFeedback, junkSuggestion, total };
}

// Which of the 4 strong signals a `?signal=` filter value corresponds to —
// "any" (default) means "at least one", matching the base flagging rule.
const SIGNAL_FILTER_KEYS = {
  flatScore: (s) => s.flatScore,
  contradictoryPair: (s) => !!s.contradictoryPair,
  mismatch: (s) => s.mismatch,
  identicalMutualFeedback: (s) => s.identicalMutualFeedback,
};

/**
 * Returns every evaluation of the given type (peer by default; optionally
 * narrowed to one week, and/or filtered by evaluator/evaluatee name, role,
 * field, or which specific signal fired) with at least one of the 4
 * "strong" signals — a flat score of 5 or below across all 7 parameters, a
 * contradictory strength/weakness tag pair, an extreme-score/trajectory
 * mismatch, or (peer only) an evaluation that exactly mirrors the other
 * direction of the same pair that same week. A non-substantive improvement
 * suggestion never triggers a flag by itself (too common — ~46% of ALL
 * submissions — to mean much alone), but is reported as corroborating
 * context once a strong signal has already fired.
 *
 * For a self-evaluation, evaluator and evaluatee are the same person
 * (see evaluations.controller.js) — the signals themselves are generic to
 * any evaluation row and need no special-casing, only the frontend's
 * display differs (a self row shows one person, not "A -> B").
 */
export async function getDataQualityFlags(projectId, weekId, evalType = "peer", filters = {}) {
  const { name, role, field, signal } = filters;
  const personMatch = (extra) => ({
    ...(name ? { name: { contains: name, mode: "insensitive" } } : {}),
    ...(role ? { role } : {}),
    ...(field ? { field } : {}),
    ...extra,
  });
  const personFilterActive = Boolean(name || role || field);

  const rows = await prisma.evaluation.findMany({
    where: {
      eval_type: evalType,
      week: { project_id: projectId, ...(weekId ? { id: weekId } : {}) },
      ...(personFilterActive
        ? { OR: [{ evaluator: personMatch() }, { evaluatee: personMatch() }] }
        : {}),
    },
    include: {
      week: { select: { id: true, label: true, week_number: true } },
      evaluator: { select: { id: true, name: true, role: true, field: true } },
      evaluatee: { select: { id: true, name: true, role: true, field: true } },
    },
    orderBy: { submitted_at: "desc" },
  });

  // The identicalMutualFeedback check needs the OTHER HALF of every pair
  // too, regardless of whatever name/role/field filter narrowed `rows`
  // above — a filter could otherwise hide the one row that would have
  // confirmed the match. Fetched unfiltered (peer only — a self row has
  // no "other direction" to compare against) over the same week scope.
  const mirrorIndex = new Map();
  if (evalType === "peer") {
    const mirrorRows = await prisma.evaluation.findMany({
      where: { eval_type: "peer", week: { project_id: projectId, ...(weekId ? { id: weekId } : {}) } },
      select: {
        id: true,
        week_id: true,
        evaluator_id: true,
        evaluatee_id: true,
        strengths_tags: true,
        weakness_tags: true,
        improvement_suggestion: true,
        trajectory: true,
        submitted_at: true,
        ...Object.fromEntries(PARAM_FIELDS.map((p) => [p.key, true])),
      },
    });
    for (const r of mirrorRows) {
      mirrorIndex.set(`${r.week_id}_${r.evaluator_id}_${r.evaluatee_id}`, r);
    }
  }

  const signalFilter = signal && signal !== "any" ? SIGNAL_FILTER_KEYS[signal] : null;

  const flagged = [];
  for (const row of rows) {
    const mirror = evalType === "peer" ? mirrorIndex.get(`${row.week_id}_${row.evaluatee_id}_${row.evaluator_id}`) : null;
    const signals = detectSignals(row, mirror);
    const strongSignalCount = [
      signals.flatScore,
      !!signals.contradictoryPair,
      signals.mismatch,
      signals.identicalMutualFeedback,
    ].filter(Boolean).length;
    if (strongSignalCount === 0) continue;
    if (signalFilter && !signalFilter(signals)) continue;

    flagged.push({
      id: row.id,
      eval_type: row.eval_type,
      week: row.week,
      evaluator: row.evaluator,
      evaluatee: row.evaluatee,
      scores: Object.fromEntries(PARAM_FIELDS.map((p) => [p.key, row[p.key]])),
      total: signals.total,
      trajectory: row.trajectory,
      strengths_tags: row.strengths_tags,
      weakness_tags: row.weakness_tags,
      improvement_suggestion: row.improvement_suggestion,
      submitted_at: row.submitted_at,
      signals: {
        flatScore: signals.flatScore,
        contradictoryPair: signals.contradictoryPair,
        mismatch: signals.mismatch,
        identicalMutualFeedback: signals.identicalMutualFeedback,
        junkSuggestion: signals.junkSuggestion,
      },
      strongSignalCount,
      // The converse direction's own evaluation — only attached when the
      // identicalMutualFeedback signal actually fired, so the Data
      // Quality tab can show "the other side" (e.g. Riya -> Nitish) right
      // on this row without a second lookup or a filter round-trip.
      converse: signals.identicalMutualFeedback
        ? {
            id: mirror.id,
            scores: Object.fromEntries(PARAM_FIELDS.map((p) => [p.key, mirror[p.key]])),
            strengths_tags: mirror.strengths_tags,
            weakness_tags: mirror.weakness_tags,
            improvement_suggestion: mirror.improvement_suggestion,
            trajectory: mirror.trajectory,
            submitted_at: mirror.submitted_at,
          }
        : null,
    });
  }

  flagged.sort(
    (a, b) => b.strongSignalCount - a.strongSignalCount || new Date(b.submitted_at) - new Date(a.submitted_at)
  );

  return { flagged, totalSubmissionsChecked: rows.length };
}

/**
 * Identical Mutual Feedback summary, across one-or-more weeks — a compact
 * count for the Analytics tab (not the full review-queue row list the
 * Data Quality tab shows), reusing the exact same detectSignals check so
 * the number here always agrees with what Data Quality flags. Pairs are
 * counted once per week regardless of which direction's row is looked at
 * first, and a pair repeating across several weeks is reported as such
 * rather than silently inflating the instance count.
 */
export async function getIdenticalMutualFeedbackSummary(projectId, weekIds) {
  const [rows, weeks] = await Promise.all([
    prisma.evaluation.findMany({
      where: { eval_type: "peer", week_id: { in: weekIds }, week: { project_id: projectId } },
      select: {
        week_id: true,
        evaluator_id: true,
        evaluatee_id: true,
        strengths_tags: true,
        weakness_tags: true,
        improvement_suggestion: true,
        trajectory: true,
        ...Object.fromEntries(PARAM_FIELDS.map((p) => [p.key, true])),
      },
    }),
    prisma.week.findMany({ where: { id: { in: weekIds }, project_id: projectId }, select: { id: true, label: true } }),
  ]);
  const weekLabel = new Map(weeks.map((w) => [w.id, w.label]));

  const rowIndex = new Map();
  for (const r of rows) rowIndex.set(`${r.week_id}_${r.evaluator_id}_${r.evaluatee_id}`, r);

  const seenPairWeeks = new Set();
  const byPair = new Map();
  for (const row of rows) {
    const mirror = rowIndex.get(`${row.week_id}_${row.evaluatee_id}_${row.evaluator_id}`);
    if (!mirror) continue;
    const pairWeekKey = `${row.week_id}_${Math.min(row.evaluator_id, row.evaluatee_id)}_${Math.max(row.evaluator_id, row.evaluatee_id)}`;
    if (seenPairWeeks.has(pairWeekKey)) continue;
    const isIdentical =
      PARAM_FIELDS.every((p) => Number(row[p.key]) === Number(mirror[p.key])) &&
      sameTagSet(row.strengths_tags, mirror.strengths_tags) &&
      sameTagSet(row.weakness_tags, mirror.weakness_tags);
    if (!isIdentical) continue;
    seenPairWeeks.add(pairWeekKey);
    const pairKey = `${Math.min(row.evaluator_id, row.evaluatee_id)}_${Math.max(row.evaluator_id, row.evaluatee_id)}`;
    if (!byPair.has(pairKey)) byPair.set(pairKey, []);
    // "A" is whichever side of the pair is the lower user id, kept
    // consistent across weeks so the instance list always lines up with
    // the same userA/userB the pair-level summary reports.
    const [lowId] = pairKey.split("_").map(Number);
    const a = row.evaluator_id === lowId ? row : mirror;
    const b = row.evaluator_id === lowId ? mirror : row;
    byPair.get(pairKey).push({
      weekId: row.week_id,
      weekLabel: weekLabel.get(row.week_id) || null,
      scores: Object.fromEntries(PARAM_FIELDS.map((p) => [p.key, a[p.key]])),
      strengths_tags: a.strengths_tags,
      weakness_tags: a.weakness_tags,
      aSuggestion: a.improvement_suggestion,
      aTrajectory: a.trajectory,
      bSuggestion: b.improvement_suggestion,
      bTrajectory: b.trajectory,
    });
  }

  const userIds = [...new Set([...byPair.keys()].flatMap((k) => k.split("_").map(Number)))];
  const users = userIds.length ? await prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true } }) : [];
  const nameById = Object.fromEntries(users.map((u) => [u.id, u.name]));

  const pairs = [...byPair.entries()]
    .map(([key, instances]) => {
      const [a, b] = key.split("_").map(Number);
      return {
        userA: nameById[a] || null,
        userB: nameById[b] || null,
        weeksMatched: instances.length,
        instances: instances.sort((x, y) => (x.weekLabel || "").localeCompare(y.weekLabel || "")),
      };
    })
    .sort((x, y) => y.weeksMatched - x.weeksMatched);

  const instanceCount = pairs.reduce((a, p) => a + p.weeksMatched, 0);
  return {
    instanceCount,
    pairCount: byPair.size,
    maxRepeat: pairs.length ? pairs[0].weeksMatched : 0,
    pairs,
  };
}
