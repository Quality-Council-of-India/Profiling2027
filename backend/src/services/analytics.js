// Admin Analytics Dashboard — Technical Spec §4.6.
import { prisma } from "../utils/prisma.js";
import { roleFilterForScope, analyticsScope } from "./access.js";
import { ROLES } from "../utils/roles.js";
import { PARAM_FIELDS, WEAKNESS_TAGS } from "../utils/constants.js";
import { fieldList, sharesField } from "../utils/fields.js";

function clamp(n, lo, hi) {
  return Math.max(lo, Math.min(hi, n));
}

// "None" is a valid, honest tag choice (added so nobody is forced to pick a
// real strength/weakness when there genuinely isn't one) but it isn't itself
// a strength or weakness — every tag-frequency ranking and tag-count signal
// below excludes it, the same way they'd never count "Others" as if it were
// one specific recurring tag.
const NONE_TAG = "None";
const excludeNoneTag = (tags) => tags.filter((t) => t !== NONE_TAG);

// A flat, factual remark can read as genuinely negative without proposing
// any action at all (e.g. "Disappointing", "Was absent half the week") —
// hasActionableSignal alone would miss these, since nothing in them says
// what to DO differently. Checked only as a fallback when a suggestion
// isn't already actionable, so it only ever moves a response from
// "positive" to "critical", never the other way.
const TONE_NEGATIVE_WORDS = ["disappoint", "absent", "poor", "lack", "weak", "struggl", "fail", "concern", "issue", "problem"];
function suggestionTone(text) {
  const low = text.toLowerCase();
  return TONE_NEGATIVE_WORDS.some((w) => low.includes(w)) ? "negative" : "neutral";
}

/**
 * Who counts for a week-scoped analytics query: anyone currently active
 * (as before), PLUS anyone who has since been deactivated/reshuffled away
 * but has at least one ComputedScore row in the selected week(s) — a
 * closed week's stats shouldn't lose someone's contribution just because
 * they're no longer on the team today. Someone with no ComputedScore row
 * in range (e.g. a brand-new hire viewing a week before they joined) is
 * still correctly excluded by each function's own "scores.length === 0 ->
 * skip" check, unchanged.
 */
function activeOrScoredWhere(weekIds) {
  return { OR: [{ is_active: true }, { computedScores: { some: { week_id: { in: weekIds } } } }] };
}

/**
 * A user's field for a week-scoped display: for a SINGLE selected week,
 * the field frozen on that week's ComputedScore row (accurate even after a
 * later reshuffle) if one was recorded, falling back to the user's current
 * field for rows computed before that snapshot column existed. For
 * multiple selected weeks (including "Cumulative"), deliberately still the
 * user's CURRENT field — same reconciliation tradeoff getFieldStandings
 * has always used: a multi-week average doesn't have to decide which of
 * several historical field names to file one person's blended score under.
 */
function effectiveField(user, weekIds) {
  if (weekIds.length === 1) {
    const score = user.computedScores.find((s) => s.week_id === weekIds[0]);
    if (score?.field) return score.field;
  }
  return user.field;
}

/**
 * Optional field narrowing for the Team-Wide Analytics cards that support
 * it — an Admin/Lead picking one field out of the dropdown. Filtered on
 * each user's effectiveField() (the same historical-vs-live resolution
 * every other per-week field lookup uses), not a raw Prisma `where`,
 * since a CASU Anchor's field can be a comma-joined multi-field string.
 * `field` falsy (unset/"All Fields") is a no-op.
 */
function filterByField(users, weekIds, field) {
  if (!field) return users;
  return users.filter((u) => fieldList(effectiveField(u, weekIds)).includes(field));
}

/**
 * §4.6.01 Field-Wise Heatmap: 10 fields x 7 parameters, avg peer scores.
 * weekIds is one-or-more — same "averaged across the selection" rule as
 * getFieldStandings/getRankings: each person's own per-parameter peer score
 * is averaged across their scored weeks in the selection FIRST, then those
 * per-person averages are averaged again within each field. Grouped by
 * effectiveField() — the frozen per-week snapshot for a single closed week,
 * current field for a multi-week/cumulative selection (see effectiveField).
 */
export async function getFieldHeatmap(projectId, weekIds, scope) {
  const users = await prisma.user.findMany({
    where: {
      project_id: projectId,
      ...activeOrScoredWhere(weekIds),
      field: { not: null },
      ...roleFilterForScope(scope),
    },
    include: { computedScores: { where: { week_id: { in: weekIds } } } },
  });

  const byField = {};
  for (const u of users) {
    const scores = u.computedScores;
    if (scores.length === 0) continue;
    const avgByParam = Object.fromEntries(
      PARAM_FIELDS.map((p) => [p.label, scores.reduce((a, s) => a + Number(s[`${p.key}_peer`]), 0) / scores.length])
    );
    for (const field of fieldList(effectiveField(u, weekIds))) {
      byField[field] ??= { count: 0, sums: Object.fromEntries(PARAM_FIELDS.map((p) => [p.label, 0])) };
      byField[field].count += 1;
      for (const p of PARAM_FIELDS) {
        byField[field].sums[p.label] += avgByParam[p.label];
      }
    }
  }

  return Object.entries(byField).map(([field, { count, sums }]) => {
    const row = { field, count };
    let total = 0;
    for (const p of PARAM_FIELDS) {
      const avg = count > 0 ? sums[p.label] / count : 0;
      row[p.label] = Math.round(avg * 100) / 100;
      total += avg;
    }
    row.avg = Math.round((total / PARAM_FIELDS.length) * 100) / 100;
    return row;
  });
}

function sapaBucket(sapa) {
  if (sapa === null || sapa === undefined) return null;
  const v = Number(sapa);
  if (v > 1.1) return "over";
  if (v < 0.9) return "under";
  return "aligned";
}

/**
 * §4.6.03 SAPA Distribution — by role and by field. weekIds is one-or-more:
 * each person's SAPA factor is averaged across their scored weeks in the
 * selection FIRST, then that single averaged figure is bucketed into
 * over/aligned/under — same two-step-averaging convention as the heatmap,
 * so a person's classification doesn't wobble between weeks.
 */
export async function getSapaDistribution(projectId, weekIds, scope, field) {
  const users = filterByField(
    await prisma.user.findMany({
      where: { project_id: projectId, ...activeOrScoredWhere(weekIds), ...roleFilterForScope(scope) },
      include: { computedScores: { where: { week_id: { in: weekIds } } } },
    }),
    weekIds,
    field
  );

  function distribute(groupKeysFn) {
    const groups = {};
    for (const u of users) {
      const scored = u.computedScores.filter((s) => s.sapa_factor !== null);
      if (scored.length === 0) continue;
      const avgSapa = scored.reduce((a, s) => a + Number(s.sapa_factor), 0) / scored.length;
      const bucket = sapaBucket(avgSapa);
      if (!bucket) continue;
      // A CASU Anchor covering more than one field counts toward each of them.
      for (const key of groupKeysFn(u)) {
        groups[key] ??= { over: 0, aligned: 0, under: 0, sapaSum: 0, sapaCount: 0, members: { over: [], aligned: [], under: [] } };
        groups[key][bucket] += 1;
        groups[key].sapaSum += avgSapa;
        groups[key].sapaCount += 1;
        groups[key].members[bucket].push({ id: u.id, name: u.name, sapa: Math.round(avgSapa * 100) / 100 });
      }
    }
    return Object.entries(groups).map(([key, g]) => {
      const total = g.over + g.aligned + g.under;
      return {
        key,
        over: total ? Math.round((g.over / total) * 100) : 0,
        aligned: total ? Math.round((g.aligned / total) * 100) : 0,
        under: total ? Math.round((g.under / total) * 100) : 0,
        avg: g.sapaCount ? Math.round((g.sapaSum / g.sapaCount) * 1000) / 1000 : null,
        members: g.members,
      };
    });
  }

  return {
    byRole: distribute((u) => [u.role]),
    byField: distribute((u) => {
      const field = effectiveField(u, weekIds);
      return field ? fieldList(field) : ["—"];
    }),
  };
}

/**
 * §4.6.02 Quadrant Analysis: X = avg peer score, Y = sentiment of qualitative
 * feedback received. Sentiment is a lightweight heuristic (no NLP model
 * available in this stack): blends the week-over-week Trajectory answers
 * (Improved/Stayed the Same/Declined) with the strength-vs-weakness tag
 * balance, both from peer submissions. Replace with a real sentiment model
 * if/when available. weekIds is one-or-more: performance is averaged across
 * the selection's scored weeks (same rule as getRankings), and sentiment is
 * computed from every peer submission POOLED across the selection, not just
 * the latest week.
 */
export async function getQuadrantData(projectId, weekIds, scope, field) {
  const users = filterByField(
    await prisma.user.findMany({
      where: { project_id: projectId, ...activeOrScoredWhere(weekIds), ...roleFilterForScope(scope) },
      include: {
        computedScores: { where: { week_id: { in: weekIds } } },
        evaluationsReceived: {
          where: { week_id: { in: weekIds }, eval_type: "peer" },
          select: { trajectory: true, strengths_tags: true, weakness_tags: true },
        },
      },
    }),
    weekIds,
    field
  );

  return users
    .map((u) => {
      const scores = u.computedScores;
      if (scores.length === 0) return null;
      const avgPerformance = scores.reduce((a, s) => a + Number(s.total_peer), 0) / scores.length;
      const peerEvals = u.evaluationsReceived;
      const improved = peerEvals.filter((e) => e.trajectory === "improved").length;
      const declined = peerEvals.filter((e) => e.trajectory === "declined").length;
      // "not_applicable" (first-time evaluations, or Week 1) carries no
      // directional signal, so it's excluded from the denominator rather
      // than counted as neutral.
      const scoredTrajectoryCount = peerEvals.filter((e) => e.trajectory !== "not_applicable").length;
      const strengthCount = peerEvals.reduce((a, e) => a + excludeNoneTag(e.strengths_tags).length, 0);
      const weaknessCount = peerEvals.reduce((a, e) => a + excludeNoneTag(e.weakness_tags).length, 0);

      const trajectorySignal = scoredTrajectoryCount ? (improved - declined) / scoredTrajectoryCount : 0;
      const tagSignal =
        strengthCount + weaknessCount > 0
          ? (strengthCount - weaknessCount) / (strengthCount + weaknessCount)
          : 0;
      const sentiment = clamp(trajectorySignal * 0.5 + tagSignal * 0.5, -1, 1);

      return {
        id: u.id,
        name: u.name,
        role: u.role,
        field: effectiveField(u, weekIds),
        performance: Math.round(avgPerformance * 100) / 100, // X axis, out of 49
        sentiment: Math.round(sentiment * 100) / 100, // Y axis, [-1, 1]
        // Raw ingredients behind `sentiment`, for a hover breakdown on the
        // Quadrant chart — not used for plotting, just for transparency.
        breakdown: {
          peerResponseCount: peerEvals.length,
          improved,
          declined,
          scoredTrajectoryCount,
          trajectorySignal: Math.round(trajectorySignal * 1000) / 1000,
          strengthTagCount: strengthCount,
          weaknessTagCount: weaknessCount,
          tagSignal: Math.round(tagSignal * 1000) / 1000,
        },
      };
    })
    .filter(Boolean);
}

// Self-vs-peer gap on a single 1-7 parameter — same thresholds as the
// individual Performance Scorecard (scorecard.js), so a team-wide view and
// a personal one always agree on what counts as "aligned".
const GAP_ALIGNED = 1.0;
const GAP_MODERATE = 2.0;
function gapBucket(diff) {
  if (diff <= GAP_ALIGNED) return "aligned";
  if (diff <= GAP_MODERATE) return "someGap";
  return "largeGap";
}

// "Aligned" only measures self-vs-peer AGREEMENT, not performance level —
// self=3/peer=3 (both saying "this is weak") counts as Aligned exactly like
// self=6/peer=6 does, since the person's self-perception matches how peers
// see them either way. That's a real blind spot for a team-wide view: an
// "Aligned" bar reads as reassuring even when it's hiding agreed-weak
// scores. This sub-splits Aligned by performance level so both are still
// visible. Threshold checked against real Week 1 + Week 2 data before
// picking a number: this team's ratings cluster tightly high (peer scores
// are 5 or 6 98%+ of the time), so a literal "below the 1-7 scale's
// midpoint (4)" cutoff never fires at all — 0 of 714 real Aligned pairs
// had both self and peer below 4. 5 is the lowest cutoff that actually
// separates out a real (if small — about 1%) "agreed-weak" group given how
// this team actually rates.
const ALIGNED_NEEDS_ATTENTION_THRESHOLD = 5;

/** Aligned pairs only: "needs attention" when BOTH self and peer are below the threshold, else "strong". */
function alignedSubBucket(selfV, peerV) {
  return selfV < ALIGNED_NEEDS_ATTENTION_THRESHOLD && peerV < ALIGNED_NEEDS_ATTENTION_THRESHOLD
    ? "alignedNeedsAttention"
    : "alignedStrong";
}

/**
 * Per-Parameter Alignment — team-wide self-vs-peer gap distribution for
 * each of the 7 parameters. Complements the heatmap (which only shows
 * peer-score magnitude): this answers "how many people are aligned/have
 * some gap/have a large gap" on each parameter, team-wide. weekIds is
 * one-or-more: each (person, scored week) pair contributes its own gap
 * classification, so someone scored in 3 of 5 selected weeks contributes 3
 * data points, not one averaged point — this pools every week's evaluation
 * instances together rather than pre-averaging a person's gap across weeks.
 */
export async function getParameterAlignment(projectId, weekIds, scope, field) {
  const users = filterByField(
    await prisma.user.findMany({
      where: { project_id: projectId, ...activeOrScoredWhere(weekIds), role: { not: ROLES.ADMIN }, ...roleFilterForScope(scope) },
      include: { computedScores: { where: { week_id: { in: weekIds } } } },
    }),
    weekIds,
    field
  );

  const buckets = Object.fromEntries(
    PARAM_FIELDS.map((p) => [p.key, { alignedStrong: 0, alignedNeedsAttention: 0, someGap: 0, largeGap: 0 }])
  );
  for (const u of users) {
    for (const score of u.computedScores) {
      for (const p of PARAM_FIELDS) {
        const selfV = Number(score[`${p.key}_self`]);
        const peerV = Number(score[`${p.key}_peer`]);
        const bucket = gapBucket(Math.abs(selfV - peerV));
        buckets[p.key][bucket === "aligned" ? alignedSubBucket(selfV, peerV) : bucket] += 1;
      }
    }
  }

  return PARAM_FIELDS.map((p) => {
    const b = buckets[p.key];
    const aligned = b.alignedStrong + b.alignedNeedsAttention;
    return { key: p.key, label: p.label, ...b, aligned, total: aligned + b.someGap + b.largeGap };
  });
}

/**
 * Same as getParameterAlignment, but one row per week — feeds the "% Aligned
 * over time" trend chart shown when more than one week is selected.
 */
export async function getParameterAlignmentTrend(projectId, weekIds, scope, field) {
  const weeks = await prisma.week.findMany({
    where: { id: { in: weekIds }, project_id: projectId },
    orderBy: { week_number: "asc" },
  });
  const users = filterByField(
    await prisma.user.findMany({
      where: { project_id: projectId, ...activeOrScoredWhere(weekIds), role: { not: ROLES.ADMIN }, ...roleFilterForScope(scope) },
      include: { computedScores: { where: { week_id: { in: weekIds } } } },
    }),
    weekIds,
    field
  );

  return weeks.map((week) => {
    const buckets = Object.fromEntries(PARAM_FIELDS.map((p) => [p.key, { aligned: 0, someGap: 0, largeGap: 0 }]));
    for (const u of users) {
      const score = u.computedScores.find((s) => s.week_id === week.id);
      if (!score) continue;
      for (const p of PARAM_FIELDS) {
        const diff = Math.abs(Number(score[`${p.key}_self`]) - Number(score[`${p.key}_peer`]));
        buckets[p.key][gapBucket(diff)] += 1;
      }
    }
    const row = { weekLabel: week.label, weekNumber: week.week_number };
    for (const p of PARAM_FIELDS) {
      const b = buckets[p.key];
      const total = b.aligned + b.someGap + b.largeGap;
      row[p.key] = total > 0 ? Math.round((b.aligned / total) * 100) : null;
    }
    return row;
  });
}

const TEAM_TAGS_TOP_N = 10;

/**
 * Team Strengths & Growth Areas — strengths/weakness tag frequency across
 * every peer evaluation received, team-wide (scoped the same way as the
 * other aggregate views). weekIds is one-or-more — every peer evaluation
 * across the whole selection is pooled into one frequency count, same as
 * every other Team-Wide Analytics card. Each tag's % is its share of every
 * peer evaluation response in the selection (not of total tag-selections,
 * so multi-tag responses don't inflate the denominator).
 */
const OTHERS_TAG = "Others";

/**
 * What's actually behind the "Others" tag's free text — most of it turns
 * out to be a disguised non-answer ("NA", "None", ".") typed into the
 * free-text box instead of the dedicated "None" tag, not a hidden second
 * theme. Reuses the same substantive/non-substantive classifier the
 * suggestion-quality checks use, so "disguised non-answer" means the exact
 * same thing here as it does everywhere else in the product.
 */
function splitOthersTexts(texts) {
  const genuine = [];
  let nonAnswerCount = 0;
  for (const t of texts) {
    if (!t || isNonSubstantive(tokenizeSuggestion(t))) nonAnswerCount += 1;
    else genuine.push(t);
  }
  return { total: texts.length, nonAnswerCount, genuineCount: genuine.length, genuineSamples: genuine.slice(0, 5) };
}

export async function getTeamTagFrequency(projectId, weekIds, scope, field) {
  const users = filterByField(
    await prisma.user.findMany({
      where: { project_id: projectId, ...activeOrScoredWhere(weekIds), role: { not: ROLES.ADMIN }, ...roleFilterForScope(scope) },
      include: {
        computedScores: { where: { week_id: { in: weekIds } } },
        evaluationsReceived: {
          where: { week_id: { in: weekIds }, eval_type: "peer" },
          select: { strengths_tags: true, weakness_tags: true, strengths_other_text: true, weakness_other_text: true },
        },
      },
    }),
    weekIds,
    field
  );

  const strengthFreq = {};
  const weaknessFreq = {};
  const strengthOthersTexts = [];
  const weaknessOthersTexts = [];
  let responseCount = 0;
  for (const u of users) {
    for (const e of u.evaluationsReceived) {
      responseCount += 1;
      for (const tag of excludeNoneTag(e.strengths_tags)) strengthFreq[tag] = (strengthFreq[tag] || 0) + 1;
      for (const tag of excludeNoneTag(e.weakness_tags)) weaknessFreq[tag] = (weaknessFreq[tag] || 0) + 1;
      if (e.strengths_tags.includes(OTHERS_TAG) && e.strengths_other_text) strengthOthersTexts.push(e.strengths_other_text);
      if (e.weakness_tags.includes(OTHERS_TAG) && e.weakness_other_text) weaknessOthersTexts.push(e.weakness_other_text);
    }
  }

  const topSorted = (freq) =>
    Object.entries(freq)
      .map(([tag, count]) => ({ tag, count, pct: responseCount ? Math.round((count / responseCount) * 100) : 0 }))
      .sort((a, b) => b.count - a.count)
      .slice(0, TEAM_TAGS_TOP_N);

  return {
    strengths: topSorted(strengthFreq),
    weaknesses: topSorted(weaknessFreq),
    responseCount,
    othersBreakdown: {
      strengths: splitOthersTexts(strengthOthersTexts),
      weaknesses: splitOthersTexts(weaknessOthersTexts),
    },
  };
}

const TAG_TREND_TOP_N = 5;

/**
 * Same idea as getTeamTagFrequency, but tracked over several weeks — picks
 * a FIXED top-N set of tags (by total frequency across the whole selected
 * range) so the trend lines track the same tags week to week, rather than
 * whichever tags happened to be #1-5 in any single week.
 */
export async function getTeamTagTrend(projectId, weekIds, scope, field) {
  const weeks = await prisma.week.findMany({
    where: { id: { in: weekIds }, project_id: projectId },
    orderBy: { week_number: "asc" },
  });
  const users = filterByField(
    await prisma.user.findMany({
      where: { project_id: projectId, ...activeOrScoredWhere(weekIds), role: { not: ROLES.ADMIN }, ...roleFilterForScope(scope) },
      include: {
        computedScores: { where: { week_id: { in: weekIds } } },
        evaluationsReceived: {
          where: { week_id: { in: weekIds }, eval_type: "peer" },
          select: { week_id: true, strengths_tags: true, weakness_tags: true },
        },
      },
    }),
    weekIds,
    field
  );

  const perWeekStrength = new Map(weeks.map((w) => [w.id, {}]));
  const perWeekWeakness = new Map(weeks.map((w) => [w.id, {}]));
  const totalStrength = {};
  const totalWeakness = {};
  for (const u of users) {
    for (const e of u.evaluationsReceived) {
      const sBucket = perWeekStrength.get(e.week_id);
      const wBucket = perWeekWeakness.get(e.week_id);
      if (!sBucket) continue;
      for (const tag of excludeNoneTag(e.strengths_tags)) {
        sBucket[tag] = (sBucket[tag] || 0) + 1;
        totalStrength[tag] = (totalStrength[tag] || 0) + 1;
      }
      for (const tag of excludeNoneTag(e.weakness_tags)) {
        wBucket[tag] = (wBucket[tag] || 0) + 1;
        totalWeakness[tag] = (totalWeakness[tag] || 0) + 1;
      }
    }
  }

  const topTags = (totals) =>
    Object.entries(totals)
      .sort((a, b) => b[1] - a[1])
      .slice(0, TAG_TREND_TOP_N)
      .map(([tag]) => tag);
  const strengthTags = topTags(totalStrength);
  const weaknessTags = topTags(totalWeakness);

  const trendFor = (tags, perWeek) =>
    weeks.map((week) => {
      const bucket = perWeek.get(week.id) || {};
      const row = { weekLabel: week.label, weekNumber: week.week_number };
      for (const tag of tags) row[tag] = bucket[tag] || 0;
      return row;
    });

  return {
    strengthTags,
    weaknessTags,
    strengthTrend: trendFor(strengthTags, perWeekStrength),
    weaknessTrend: trendFor(weaknessTags, perWeekWeakness),
  };
}

// Generic English function words, plus a few filler verbs specific to how
// this questionnaire's suggestions tend to be phrased ("needs to improve...",
// "should take...") — excluded before clustering so near-duplicate
// suggestions match on their actual THEMES (communication, ownership,
// deadlines, ...) instead of on filler words shared by every answer.
// Deliberately generous rather than exhaustive.
const SUGGESTION_STOPWORDS = new Set([
  "the", "a", "an", "to", "and", "of", "in", "on", "for", "is", "are", "be", "this", "that",
  "with", "should", "needs", "need", "more", "take", "can", "could", "would", "their", "them",
  "he", "she", "they", "his", "her", "my", "as", "yet", "some", "cases", "while", "working", "from",
  "it", "its", "at", "by", "or", "but", "not", "also", "you", "your", "i", "we", "our", "us",
  "has", "have", "had", "do", "does", "did", "been", "being", "was", "were", "will", "shall",
  "may", "might", "must", "than", "so", "if", "about", "into", "up", "down", "out", "over",
  "under", "again", "further", "then", "once", "here", "there", "when", "where", "why", "how",
  "all", "any", "both", "each", "few", "most", "other", "such", "no", "nor", "only", "own",
  "same", "too", "very", "just", "don", "now", "improve", "improving", "improved", "improvement",
  "area", "areas", "things", "thing", "help", "work", "good", "well", "him", "one", "upon",
]);

// Words that show up almost exclusively in "I have nothing to add" style
// non-answers to the open-ended focus question — unlike SUGGESTION_STOPWORDS
// (generic function words present in EVERY answer), these ARE content words,
// but ones that only ever restate "no suggestion" rather than describe an
// actual action. See isNonSubstantive below.
const NON_SUBSTANTIVE_WORDS = new Set([
  "nothing", "none", "nil", "na", "suggestion", "comment", "feedback", "everything",
  "overall", "fine", "great", "doing", "keep", "job", "perfect", "excellent", "satisfied",
  "happy", "awesome", "amazing", "wonderful", "superb", "ok", "okay", "fantastic",
  "specific", "particular", "far", "concern", "issue",
  // Added after an audit found 5 of the 7 canned "nothing to add" phrases
  // (NOTHING_TO_ADD_SUGGESTIONS in frontend/utils/constants.js) failing
  // this very check, because a word inside the phrase itself — "add",
  // "week", "time", "flag", "changes", "needed", "seems" — was never in
  // this list. Every one of those 7 phrases is now checked directly below
  // the list.
  "add", "week", "time", "flag", "change", "needed", "seem",
]);

// Derivational suffixes that leave the same underlying idea across
// different grammatical forms of it — "confident"/"confidence",
// "communicate"/"communication", "interact"/"interactive" — which a
// plural-only stem treats as entirely unrelated tokens. That fragments
// clustering in two ways: two suggestions that are really the same idea
// end up as separate "Unique" entries instead of one, and a suggestion
// that really restates a fixed Weakness tag (e.g. "communicate clearly" vs
// "Needs to improve communication skills") fails to match it at all.
// Longest suffix first, and only ever STRIPPED (never replaced with
// another ending) — the output only has to be an internally consistent
// id for "same root", never a real word, so correctness here means two
// forms of one idea collapse to the same token, not that the token reads
// naturally. This is a coarse single-pass heuristic tuned to this
// dataset's vocabulary, not a general-purpose stemmer.
const DERIVATIONAL_SUFFIXES = [
  "ational", "ization", "isation", "iveness", "fulness", "ousness",
  "ability", "ibility", "ements", "ement", "ments", "ment",
  "ingly", "edly", "ancy", "ency", "ative", "ition",
  "ation", "ence", "ance", "ing", "ent", "ant", "ive", "ate",
];

// Naive plural stripping (e.g. "suggestions" -> "suggestion", "deadlines" ->
// "deadline") so a singular/plural mismatch alone doesn't stop two otherwise
// identically-worded suggestions from clustering together. Only applied to
// longer words, and never to words already ending "ss", to avoid mangling
// short unrelated words.
function stemWord(word) {
  let w = word.length >= 5 && word.endsWith("s") && !word.endsWith("ss") ? word.slice(0, -1) : word;
  for (const suffix of DERIVATIONAL_SUFFIXES) {
    if (w.length - suffix.length >= 3 && w.endsWith(suffix)) {
      w = w.slice(0, -suffix.length);
      break;
    }
  }
  // A single trailing silent "e" left over (share/shared, improve/
  // improvement) is dropped last so both forms land on the same root.
  if (w.length >= 5 && w.endsWith("e")) w = w.slice(0, -1);
  return w;
}

// isNonSubstantiveToken below compares an already-stemmed token (every
// token coming out of tokenizeSuggestion is) against this list — so the
// list itself has to be stemmed the same way, or stemming a word like
// "nothing"/"comment"/"excellent" down to "noth"/"comm"/"excell" would
// make it silently stop matching its own un-stemmed entry here.
const STEMMED_NON_SUBSTANTIVE_WORDS = new Set([...NON_SUBSTANTIVE_WORDS].map(stemWord));

export function tokenizeSuggestion(text) {
  const words = text.toLowerCase().match(/[a-z']+/g) || [];
  const tokens = [];
  for (const w of words) {
    if (w.length < 3 || SUGGESTION_STOPWORDS.has(w)) continue;
    tokens.push(stemWord(w));
  }
  return tokens;
}

// Edit distance <=1 away from a known non-substantive word — catches the
// common real typos of "nothing to add" style answers ("Nothjng", "Nothng",
// "Naa") without trying to build a general spell-checker. Only ever checked
// against NON_SUBSTANTIVE_WORDS (a short, curated list), never against
// SUGGESTION_STOPWORDS or real content words, to keep the false-positive
// risk low.
function withinEditDistanceOne(a, b) {
  if (Math.abs(a.length - b.length) > 1) return false;
  if (a === b) return true;
  const [shorter, longer] = a.length <= b.length ? [a, b] : [b, a];
  if (shorter.length === longer.length) {
    let diffs = 0;
    for (let i = 0; i < shorter.length; i++) if (shorter[i] !== longer[i]) diffs++;
    return diffs <= 1;
  }
  // longer has exactly one extra character — check it's a single insertion.
  let i = 0;
  let j = 0;
  let skipped = false;
  while (i < shorter.length && j < longer.length) {
    if (shorter[i] === longer[j]) {
      i++;
      j++;
    } else if (!skipped) {
      skipped = true;
      j++;
    } else {
      return false;
    }
  }
  return true;
}

// A "word" with no vowel-ish letter at all, past the usual length-3 filter,
// is virtually never real English content in this context — either a filler
// interjection ("Hmm", "Mmm") or keyboard mashing ("bbbcdsd", "cvbbbbbbb",
// "Jjx") — both of which genuinely carry no suggestion. "y" counts as a
// vowel here so real short words ("try", "shy", "my") aren't misflagged.
function looksLikeGibberish(token) {
  return !/[aeiouy]/.test(token);
}

/**
 * True when every remaining (non-filler) word in a suggestion is itself just
 * a generic "nothing to add" word — "Nothing", "None", "No suggestions",
 * "All good", "Everything is fine", and similar carry no actionable content,
 * but they're too short and too different from EACH OTHER (no shared literal
 * words) for the word-overlap clustering below to ever group them together
 * on its own. These are filtered out before clustering entirely, rather than
 * left to form their own confusing scatter of one-off clusters. Also treats
 * a close typo of one of these words ("Nothjng") and apparent keyboard
 * mashing/gibberish ("bbbcdsd") the same way. This is a curated keyword
 * list plus two narrow heuristics, not real language understanding — a
 * genuinely unusual non-answer can still slip through as its own small
 * cluster.
 */
function isNonSubstantiveToken(token) {
  return (
    STEMMED_NON_SUBSTANTIVE_WORDS.has(token) ||
    looksLikeGibberish(token) ||
    // Typo-catching stays against the RAW words, not the stemmed ones —
    // a typo like "Nothjng" rarely lands on a clean suffix boundary, so
    // it reaches here un-stemmed and still needs the real word to diff
    // against.
    [...NON_SUBSTANTIVE_WORDS].some((w) => withinEditDistanceOne(token, w))
  );
}

export function isNonSubstantive(tokens) {
  return tokens.length === 0 || tokens.every(isNonSubstantiveToken);
}

function jaccardSimilarity(tokensA, tokensB) {
  if (tokensA.length === 0 || tokensB.length === 0) return 0;
  const setA = new Set(tokensA);
  const setB = new Set(tokensB);
  let intersection = 0;
  for (const t of setA) if (setB.has(t)) intersection += 1;
  const unionSize = new Set([...setA, ...setB]).size;
  return unionSize === 0 ? 0 : intersection / unionSize;
}

// How much stopword-stripped word overlap two suggestions need to be
// treated as "the same suggestion" — tuned for short (5-15 content word)
// free-text answers, not long prose.
const CLUSTER_JACCARD_THRESHOLD = 0.25;

/**
 * Groups near-duplicate free-text suggestions together by word overlap
 * (Jaccard similarity on stopword-stripped tokens) — no NLP/ML service
 * available in this stack, so this only catches suggestions worded
 * similarly to each other, not ones that are merely related in meaning.
 *
 * Every new suggestion is compared against EVERY existing member of EVERY
 * existing cluster (not just whichever suggestion happened to start that
 * cluster) — it joins whichever cluster it's most similar to on AVERAGE,
 * as long as that average clears the threshold. This "average-linkage"
 * approach is deliberately not "join if similar to ANY member" (single-
 * linkage): single-linkage lets A~B~C chain together into one cluster even
 * when A and C don't actually resemble each other, which snowballs into
 * one meaningless bucket. Requiring the average over the whole cluster
 * keeps a cluster's members mutually similar to each other as it grows,
 * without needing every pair to match (too strict) or just one anchor
 * (too order-dependent). With a few hundred suggestions at most per
 * team-week, comparing every pair is computationally trivial — there's no
 * performance reason to take the cheaper anchor-only shortcut.
 */
function clusterSuggestions(texts) {
  const clusters = []; // { members: [{ text, tokens }], counts: Map<text, count> }
  for (const text of texts) {
    const tokens = tokenizeSuggestion(text);
    if (tokens.length === 0) continue;

    let bestCluster = null;
    let bestAvg = 0;
    for (const cluster of clusters) {
      const avg =
        cluster.members.reduce((sum, m) => sum + jaccardSimilarity(tokens, m.tokens), 0) / cluster.members.length;
      if (avg > bestAvg) {
        bestAvg = avg;
        bestCluster = cluster;
      }
    }

    if (bestCluster && bestAvg >= CLUSTER_JACCARD_THRESHOLD) {
      bestCluster.members.push({ text, tokens });
      bestCluster.counts.set(text, (bestCluster.counts.get(text) || 0) + 1);
    } else {
      clusters.push({ members: [{ text, tokens }], counts: new Map([[text, 1]]) });
    }
  }

  return clusters
    .map((c) => {
      const count = [...c.counts.values()].reduce((a, b) => a + b, 0);
      const representative = [...c.counts.entries()].sort((a, b) => b[1] - a[1])[0][0];
      return { members: c.members, representative, count };
    })
    .sort((a, b) => b.count - a.count);
}

/** Average similarity of `tokens` to every member of a cluster — same metric clusterSuggestions uses to grow clusters, reused here to test self-suggestion overlap against a peer cluster as a whole (not just its representative). */
function avgSimilarityToCluster(tokens, cluster) {
  return cluster.members.reduce((sum, m) => sum + jaccardSimilarity(tokens, m.tokens), 0) / cluster.members.length;
}

// Pre-tokenized once — the fixed Weakness tag vocabulary a peer picks from
// in the SAME evaluation, shown structured in Team Strengths & Growth Areas.
const WEAKNESS_TAG_TOKENS = WEAKNESS_TAGS.map(tokenizeSuggestion);

/** The fixed Weakness tag (if any) a cluster's wording most closely echoes, plus how closely. */
function bestMatchingWeaknessTag(cluster) {
  let best = null;
  WEAKNESS_TAGS.forEach((tag, i) => {
    const tagTokens = WEAKNESS_TAG_TOKENS[i];
    const sim = cluster.members.reduce((sum, m) => sum + jaccardSimilarity(m.tokens, tagTokens), 0) / cluster.members.length;
    if (!best || sim > best.sim) best = { tag, sim };
  });
  return best;
}

// Hedge/modal words that signal an actual improvement ask regardless of
// where they appear in the sentence — largely the same vocabulary already
// stripped as generic stopwords during clustering, but checked here on the
// RAW words (before stripping), since stripping is exactly what would make
// them invisible to this check.
const ACTION_MARKERS = new Set([
  "should", "could", "would", "must", "need", "needs", "improve", "increase",
  "decrease", "reduce", "avoid", "focus", "try", "ensure", "recommend",
  "suggest", "consider", "better", "more", "less", "stop", "start",
]);

// Imperative-style action verbs — catches a suggestion phrased as a bare
// command with no hedge word at all ("Attend all meetings on time"), which
// would otherwise be indistinguishable from a non-actionable remark.
// Deliberately verbs that read as instructions in this context, not generic
// verbs ("do", "make", "get") that show up in all kinds of sentences.
const ACTION_VERBS = new Set([
  "attend", "speak", "share", "document", "communicate", "ask", "check",
  "follow", "complete", "submit", "respond", "coordinate", "plan", "prepare",
  "review", "verify", "escalate", "delegate", "prioritize", "practice",
  "apply", "learn", "adopt", "maintain", "continue", "provide", "offer",
  "seek", "request", "raise", "flag", "report", "update", "track", "monitor",
  "schedule", "organize", "contribute", "participate", "engage", "listen",
  "collaborate", "use", "adhere", "proofread", "validate", "confirm",
  "clarify", "discuss", "involve", "consult", "notify", "inform", "record",
  "log", "note", "execute", "implement", "refine", "streamline", "simplify",
  "automate", "mentor", "coach", "train",
]);

// "is/was/being + <verb>" reads as a description of the person ("he is
// listening"), not an instruction ("listen more") — an ACTION_VERBS hit
// directly after one of these is not treated as an actionable signal.
const COPULA_WORDS = new Set(["is", "are", "was", "were", "has", "have", "being", "been", "be"]);

/**
 * True when a suggestion contains some signal that it's actually proposing
 * an action: a hedge/modal word anywhere in the sentence, OR an imperative-
 * style action verb not immediately preceded by a copula. There's no
 * grammar parser in this stack, so this is a curated-keyword heuristic, not
 * real imperative-mood detection — two honest failure modes remain: a bare
 * command using a verb outside ACTION_VERBS can still read as non-
 * actionable, and a descriptive sentence using an ACTION_VERB in a
 * non-adjacent tense ("He always listens well") can still read as
 * actionable. Both just mean a response lands in "Positive" vs "Unique/
 * Repetitive" — nothing is ever hidden by this check.
 */
function hasActionableSignal(text) {
  const words = text.toLowerCase().match(/[a-z']+/g) || [];
  if (words.some((w) => ACTION_MARKERS.has(w))) return true;
  for (let i = 0; i < words.length; i++) {
    if (!ACTION_VERBS.has(stemWord(words[i])) && !ACTION_VERBS.has(words[i])) continue;
    const prev = i > 0 ? words[i - 1] : null;
    if (prev && COPULA_WORDS.has(prev)) continue;
    return true;
  }
  return false;
}

/**
 * Rounds each of `counts` (a {key: count} map) to a whole percentage of
 * `total`, using largest-remainder allocation so the results always sum to
 * exactly 100 (rather than each key rounding independently and landing a
 * point or two short, e.g. 31/24/21/23 instead of summing to 100).
 */
function allocateWholePercentages(counts, total) {
  const keys = Object.keys(counts);
  if (!total) return Object.fromEntries(keys.map((k) => [k, 0]));
  const raw = keys.map((k) => (counts[k] / total) * 100);
  const floors = raw.map(Math.floor);
  const shortfall = 100 - floors.reduce((a, b) => a + b, 0);
  const byRemainderDesc = keys
    .map((_, i) => i)
    .sort((a, b) => raw[b] - floors[b] - (raw[a] - floors[a]));
  const result = [...floors];
  for (let i = 0; i < shortfall; i++) {
    result[byRemainderDesc[i]] += 1;
  }
  return Object.fromEntries(keys.map((k, i) => [k, result[i]]));
}

/**
 * What the team should focus on — every peer "single most impactful action"
 * suggestion, sorted into four always-visible categories rather than
 * ranked as one undifferentiated list (an earlier version of this excluded
 * some responses outright, which hid real data — nothing is excluded now):
 *  - Unique: a genuine actionable suggestion not already captured by the
 *    fixed Weakness tags shown, structured, in Team Strengths & Growth Areas.
 *  - Repetitive: an actionable suggestion that just restates one of those
 *    fixed tags — see bestMatchingWeaknessTag.
 *  - Non-answer: no real content ("Nothing", "None", "All good", ...) — see
 *    isNonSubstantive.
 *  - Positive: says something about the person but proposes no action
 *    ("Very calm nature", "Great team player") — see hasActionableSignal.
 * Unique/Repetitive suggestions are further grouped into clusters of near-
 * duplicate wording (word-overlap, not a bag of individual words — a word
 * cloud strips exactly the context that makes a short free-text answer
 * actionable) and each reports how many SELF-evaluations raised a similarly-
 * worded suggestion about themselves, as a self-awareness signal. Every
 * category's count/% is against the SAME total (every peer suggestion in
 * the selection), so all four percentages sum to ~100%. weekIds is
 * one-or-more: every selected week's suggestions (peer and self) are pooled
 * together before classifying.
 */
export async function getTeamFocusSuggestions(projectId, weekIds, scope, field) {
  const users = filterByField(
    await prisma.user.findMany({
      where: { project_id: projectId, ...activeOrScoredWhere(weekIds), role: { not: ROLES.ADMIN }, ...roleFilterForScope(scope) },
      include: {
        computedScores: { where: { week_id: { in: weekIds } } },
        evaluationsReceived: {
          where: { week_id: { in: weekIds }, eval_type: { in: ["peer", "self"] } },
          select: { eval_type: true, improvement_suggestion: true },
        },
      },
    }),
    weekIds,
    field
  );

  const peerTexts = [];
  const selfTexts = [];
  for (const u of users) {
    for (const e of u.evaluationsReceived) {
      if (!e.improvement_suggestion) continue;
      (e.eval_type === "peer" ? peerTexts : selfTexts).push(e.improvement_suggestion);
    }
  }

  const nonAnswerTexts = [];
  const positiveTexts = [];
  const actionableTexts = [];
  for (const text of peerTexts) {
    if (isNonSubstantive(tokenizeSuggestion(text))) {
      nonAnswerTexts.push(text);
    } else if (!hasActionableSignal(text)) {
      positiveTexts.push(text);
    } else {
      actionableTexts.push(text);
    }
  }

  const clusters = clusterSuggestions(actionableTexts);
  const selfTokenized = selfTexts.map(tokenizeSuggestion);
  const total = peerTexts.length;
  const pct = (n) => (total ? Math.round((n / total) * 100) : 0);

  const toItem = (c) => {
    const selfOverlapCount = selfTokenized.filter((tokens) => avgSimilarityToCluster(tokens, c) >= CLUSTER_JACCARD_THRESHOLD).length;
    return {
      text: c.representative,
      count: c.count,
      pct: pct(c.count),
      selfOverlapCount,
      selfOverlapPct: selfTexts.length ? Math.round((selfOverlapCount / selfTexts.length) * 100) : 0,
    };
  };

  const uniqueItems = [];
  const repetitiveItems = [];
  for (const c of clusters) {
    const match = bestMatchingWeaknessTag(c);
    if (match && match.sim >= CLUSTER_JACCARD_THRESHOLD) {
      repetitiveItems.push({ ...toItem(c), matchedTag: match.tag });
    } else {
      uniqueItems.push(toItem(c));
    }
  }

  const sumCount = (items) => items.reduce((a, it) => a + it.count, 0);
  const uniqueCount = sumCount(uniqueItems);
  const repetitiveCount = sumCount(repetitiveItems);

  // Rounding each category's % independently (plain pct()) can leave the four
  // labels a point or two short of 100 — e.g. 31/24/21/23 instead of summing
  // to 100 — because each one rounds toward/away from its own nearest integer
  // regardless of the others. Largest-remainder allocation instead rounds all
  // four together so they always add up to exactly 100 (of a non-empty total).
  const categoryPcts = allocateWholePercentages(
    { unique: uniqueCount, repetitive: repetitiveCount, nonAnswer: nonAnswerTexts.length, positive: positiveTexts.length },
    total
  );

  return {
    totalPeerSuggestions: total,
    totalSelfSuggestions: selfTexts.length,
    categories: {
      unique: { count: uniqueCount, pct: categoryPcts.unique, items: uniqueItems },
      repetitive: { count: repetitiveCount, pct: categoryPcts.repetitive, items: repetitiveItems },
      nonAnswer: { count: nonAnswerTexts.length, pct: categoryPcts.nonAnswer, texts: nonAnswerTexts },
      positive: { count: positiveTexts.length, pct: categoryPcts.positive, texts: positiveTexts },
    },
  };
}

/**
 * Team Momentum — what fraction of peer Trajectory answers said Improved /
 * Stayed the Same / Declined, team-wide. "not_applicable" (first scored
 * week for that pairing) is tracked but excluded from the scored total,
 * same convention as the Quadrant sentiment heuristic. weekIds is
 * one-or-more — every selected week's trajectory answers are pooled
 * together into one distribution.
 */
export async function getTeamTrajectory(projectId, weekIds, scope) {
  const users = await prisma.user.findMany({
    where: { project_id: projectId, ...activeOrScoredWhere(weekIds), role: { not: ROLES.ADMIN }, ...roleFilterForScope(scope) },
    include: {
      evaluationsReceived: {
        where: { week_id: { in: weekIds }, eval_type: "peer" },
        select: { trajectory: true },
      },
    },
  });

  const counts = { improved: 0, stayed_same: 0, declined: 0, not_applicable: 0 };
  for (const u of users) {
    for (const e of u.evaluationsReceived) counts[e.trajectory] += 1;
  }
  const scoredTotal = counts.improved + counts.stayed_same + counts.declined;

  return { counts, scoredTotal, total: scoredTotal + counts.not_applicable };
}

/**
 * Standings by Total Peer Score — for one week, or averaged across several
 * (the frontend's multi-select / "cumulative across all weeks" options both
 * collapse into "one or more week IDs", averaged when there's more than one).
 *
 * The ranking POOL (who counts, and the requester's numeric rank/of-count)
 * is always the true field / whole-project set — a rank number alone
 * doesn't expose anyone's individual score. What varies by role is whether
 * the full named+scored LIST is also returned, matching the same
 * visibility rules as canViewUser: Profilers get their rank only; Group/CASU
 * Anchors get their field's named list; leads/Admin get the named list at
 * their existing analytics scope (excl_casu / full).
 */
/** Sorts a pool by totalPeer descending and assigns rank/of — shared by getRankings and getFieldMemberStandings. */
function rankByTotalPeer(pool) {
  const ranked = pool.filter((u) => u.totalPeer !== null).sort((a, b) => b.totalPeer - a.totalPeer);
  return ranked.map((u, i) => ({ ...u, rank: i + 1, of: ranked.length }));
}

/**
 * Percentile rank (0-100) of each value within `values`, using the
 * standard "count below + half of ties" formula so exact ties split the
 * difference instead of all landing on the same side. A pool of 1 has no
 * peers to compare against, so every value in it is treated as neutral
 * (50) rather than trivially reading as "best" or "worst".
 */
function percentileRanks(values) {
  const n = values.length;
  if (n <= 1) return values.map(() => 50);
  return values.map((v) => {
    let below = 0;
    let tied = 0;
    for (const other of values) {
      if (other < v) below += 1;
      else if (other === v) tied += 1;
    }
    return Math.round(((below + (tied - 1) * 0.5) / (n - 1)) * 10000) / 100;
  });
}

// Below this many same-role, same-week rows, a role-local percentile isn't
// a meaningful signal — with only 2 people in a role (this project's CASU
// Lead and Project Lead roles, consistently, every week), a percentile can
// only ever land on exactly 0 or 100, which is noise wearing the costume
// of a real "how good are you against your peers" measurement, and would
// let a small role trivially dominate a cross-role ranking exactly the
// way it was supposed to stop a big role (CASU Anchor) from doing. Below
// the threshold, fall back to a percentile against the WHOLE pool passed
// in (every role together) instead of the tiny same-role group.
const MIN_ROLE_SIZE_FOR_PERCENTILE = 5;

/**
 * Turns a flat list of same-week score rows into a user_id -> percentile
 * map, where each percentile is computed against ONLY the other rows
 * sharing that same role — never against the whole cross-role pool —
 * PROVIDED that role has at least MIN_ROLE_SIZE_FOR_PERCENTILE members
 * that week; otherwise see above. This role-local comparison is what
 * makes "Team's Overall Standing" and "Overall Star Performer" fair
 * across roles that are structurally scored by different, more or less
 * generous evaluator pools (see peerMapping.js: CASU Anchors are
 * evaluated only by subordinates, everyone else by a broader mix). A raw
 * Total Peer Score comparison bakes that evaluator-generosity gap in; a
 * percentile-within-role comparison cancels it out, since "top 10% of
 * Profilers" and "top 10% of CASU Anchors" are now the same currency.
 */
function rolePercentileMap(rows, roleOf, valueOf, idOf) {
  const byRole = new Map();
  for (const row of rows) {
    const role = roleOf(row);
    if (!byRole.has(role)) byRole.set(role, []);
    byRole.get(role).push(row);
  }

  const wholePoolPercentiles = percentileRanks(rows.map(valueOf));
  const wholePoolById = new Map();
  rows.forEach((row, i) => wholePoolById.set(idOf(row), wholePoolPercentiles[i]));

  const result = new Map();
  for (const roleRows of byRole.values()) {
    if (roleRows.length < MIN_ROLE_SIZE_FOR_PERCENTILE) {
      for (const row of roleRows) result.set(idOf(row), wholePoolById.get(idOf(row)));
      continue;
    }
    const percentiles = percentileRanks(roleRows.map(valueOf));
    roleRows.forEach((row, i) => result.set(idOf(row), percentiles[i]));
  }
  return result;
}

// A single scored week is too thin a sample to place someone on a
// cross-role leaderboard fairly when the view spans MULTIPLE weeks (e.g.
// "Cumulative") — a brand-new joiner (or a reshuffle mid-cycle) whose
// first week happens to be unusually strong or weak would otherwise land
// at the very top or bottom on one data point alone, diluted among many
// other people's multi-week averages. Requiring at least this many of the
// person's OWN scored weeks (not weeks since the cycle started) keeps
// them out of this particular cross-role comparison until there's enough
// of a track record — they still appear everywhere else (their own
// Scores/Analytics, Field-Wise Standing, etc.) from week one as usual.
//
// This floor only makes sense relative to how many weeks are actually
// selected: viewing a SINGLE week, everyone's weeksCounted for that
// selection is trivially 1 (there's only one week to have been scored
// in) — applying a flat floor of 2 there would exclude literally
// everyone and empty the whole leaderboard, not just new joiners. See
// getRankings, which passes Math.min(this, weekIds.length).
const MIN_WEEKS_FOR_CROSS_ROLE_RANKING = 2;

/** Sorts a pool by role-normalized percentile descending (raw totalPeer as tiebreak) and assigns rank/of. */
function rankByPercentile(pool, minWeeksRequired) {
  const ranked = pool
    .filter((u) => u.percentile !== null && u.weeksCounted >= minWeeksRequired)
    .sort((a, b) => b.percentile - a.percentile || b.totalPeer - a.totalPeer);
  return ranked.map((u, i) => ({ ...u, rank: i + 1, of: ranked.length }));
}

/**
 * Per-user average totalPeer/totalSelf across the given weeks, for a set
 * of users — plus each user's own average role-normalized percentile
 * (each of their scored weeks converted to a percentile within their own
 * role for that one week, via rolePercentileMap, then averaged the same
 * way totalPeer is averaged).
 */
function averageScoresByUser(users, weekIds) {
  const rowsByWeek = new Map();
  for (const u of users) {
    for (const s of u.computedScores) {
      if (!rowsByWeek.has(s.week_id)) rowsByWeek.set(s.week_id, []);
      rowsByWeek.get(s.week_id).push({ userId: u.id, role: u.role, totalPeer: Number(s.total_peer) });
    }
  }
  const percentileByUserWeek = new Map(); // `${userId}:${weekId}` -> percentile
  for (const [weekId, rows] of rowsByWeek) {
    const map = rolePercentileMap(rows, (r) => r.role, (r) => r.totalPeer, (r) => r.userId);
    for (const [userId, pct] of map) percentileByUserWeek.set(`${userId}:${weekId}`, pct);
  }

  return users.map((u) => {
    const scores = u.computedScores;
    const totalPeer = scores.length
      ? scores.reduce((a, s) => a + Number(s.total_peer), 0) / scores.length
      : null;
    const totalSelf = scores.length
      ? scores.reduce((a, s) => a + Number(s.total_self), 0) / scores.length
      : null;
    const percentile = scores.length
      ? scores.reduce((a, s) => a + (percentileByUserWeek.get(`${u.id}:${s.week_id}`) ?? 50), 0) / scores.length
      : null;
    return {
      id: u.id,
      name: u.name,
      role: u.role,
      field: effectiveField(u, weekIds),
      totalPeer: totalPeer === null ? null : Math.round(totalPeer * 100) / 100,
      totalSelf: totalSelf === null ? null : Math.round(totalSelf * 100) / 100,
      percentile: percentile === null ? null : Math.round(percentile * 100) / 100,
      weeksCounted: scores.length,
    };
  });
}

export async function getRankings(projectId, requester, weekIds) {
  const users = await prisma.user.findMany({
    where: { project_id: projectId, ...activeOrScoredWhere(weekIds), role: { not: ROLES.ADMIN } },
    include: { computedScores: { where: { week_id: { in: weekIds } } } },
  });

  const withAvg = averageScoresByUser(users, weekIds);
  // Field-Wise Standing still ranks by raw Total Peer Score — a field
  // groups people across roles too, but that's a separate, not-yet-asked-
  // for change (see the role-normalization discussion). Only the flat
  // cross-role "Team's Overall Standing" pool below switches to percentile.
  const rank = rankByTotalPeer;

  let field = null;
  if (requester.field) {
    // For a single closed week, use the requester's OWN historically-frozen
    // field (myRecord.field, already resolved via effectiveField inside
    // averageScoresByUser) rather than their current live field —
    // otherwise someone who's since moved fields would see "not enough
    // data" for a past week (their live field shares nothing with anyone's
    // historical one), and the card title would show today's field name
    // instead of what was actually true back then. Falls back to the live
    // field for the rare case they have no record in this selection at all.
    const myRecord = withAvg.find((u) => u.id === requester.id);
    const myEffectiveField = myRecord?.field ?? requester.field;
    const fieldPool = rank(withAvg.filter((u) => sharesField({ field: myEffectiveField }, u)));
    const mine = fieldPool.find((u) => u.id === requester.id);
    const canSeeFieldList = [ROLES.GROUP_ANCHOR, ROLES.CASU_ANCHOR, ROLES.CASU_LEAD, ROLES.ADMIN].includes(
      requester.role
    );
    field = {
      myRank: mine?.rank ?? null,
      totalInField: fieldPool.length,
      list: canSeeFieldList ? fieldPool : null,
      // The field name the card title should show for this week selection
      // — see the comment above on why this can differ from the
      // requester's live/current field.
      fieldLabel: myEffectiveField,
    };
  }

  const scope = analyticsScope(requester);
  const overallPool = rankByPercentile(withAvg, Math.min(MIN_WEEKS_FOR_CROSS_ROLE_RANKING, weekIds.length));
  const mineOverall = overallPool.find((u) => u.id === requester.id);
  const overallList =
    scope === "personal"
      ? null
      : scope === "excl_casu"
      ? overallPool.filter((u) => [ROLES.PROFILER, ROLES.GROUP_ANCHOR].includes(u.role))
      : overallPool;

  const overall = {
    myRank: mineOverall?.rank ?? null,
    totalOverall: overallPool.length,
    list: overallList,
  };

  return { field, overall };
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

/**
 * Week-on-week Total Peer Score comparison for the Analytics tab's line
 * graph: the requester's own score vs their sub-field's average vs the
 * whole (non-admin) team's average, one point per open/closed week.
 * Field/overall averages only count users who already have a
 * computed_scores row for that week (mirrors getFieldHeatmap) — a week
 * nobody's been scored in yet simply produces a null average, not a 0.
 *
 * Each week's field grouping is resolved from THAT WEEK's own frozen
 * computed_scores.field snapshot (falling back to the live user.field only
 * when no snapshot exists, e.g. a user who has never been scored) — never
 * from the target's current/live field. Without this, a roster reshuffle
 * after a week closes would silently repaint which field group an
 * already-closed week's point was compared against. Every row here already
 * comes from a computed_scores join scoped to this exact week, so — unlike
 * most other analytics functions — there's no separate is_active filter:
 * having a score for the week IS the membership test for that week.
 */
export async function getPeerScoreTrendComparison(projectId, targetUser) {
  const weeks = await prisma.week.findMany({
    where: { project_id: projectId, status: { not: "upcoming" } },
    orderBy: { week_number: "asc" },
  });
  if (weeks.length === 0) return [];
  const weekIds = weeks.map((w) => w.id);

  const scores = await prisma.computedScore.findMany({
    where: {
      week_id: { in: weekIds },
      user: { project_id: projectId, role: { not: ROLES.ADMIN } },
    },
    select: { week_id: true, user_id: true, total_peer: true, field: true, user: { select: { field: true } } },
  });

  const byWeek = new Map();
  for (const s of scores) {
    if (!byWeek.has(s.week_id)) byWeek.set(s.week_id, []);
    byWeek.get(s.week_id).push(s);
  }

  return weeks.map((w) => {
    const rows = byWeek.get(w.id) || [];
    const mine = rows.find((r) => r.user_id === targetUser.id);
    const myFieldThisWeek = mine ? mine.field ?? mine.user.field : targetUser.field;
    const fieldRows = myFieldThisWeek
      ? rows.filter((r) => sharesField({ field: myFieldThisWeek }, { field: r.field ?? r.user.field }))
      : [];
    const fieldAvg = fieldRows.length
      ? round2(fieldRows.reduce((a, r) => a + Number(r.total_peer), 0) / fieldRows.length)
      : null;
    const overallAvg = rows.length
      ? round2(rows.reduce((a, r) => a + Number(r.total_peer), 0) / rows.length)
      : null;
    return {
      week: { id: w.id, label: w.label, week_number: w.week_number, status: w.status },
      selfTotalPeer: mine ? Number(mine.total_peer) : null,
      fieldAvgTotalPeer: fieldAvg,
      fieldLabel: myFieldThisWeek,
      overallAvgTotalPeer: overallAvg,
    };
  });
}

/**
 * Field-Wise Standing — a leaderboard of FIELDS rather than individuals, for
 * roles that don't belong to a single field themselves (Admin, CASU Lead,
 * Project Lead) and so have no meaningful "your field" rank. Same averaging
 * rule as getRankings: one or more week IDs, averaged per person first, then
 * per field.
 */
export async function getFieldStandings(projectId, weekIds, scope) {
  const users = await prisma.user.findMany({
    where: {
      project_id: projectId,
      ...activeOrScoredWhere(weekIds),
      role: { not: ROLES.ADMIN },
      field: { not: null },
      ...roleFilterForScope(scope),
    },
    include: { computedScores: { where: { week_id: { in: weekIds } } } },
  });

  const byField = new Map();
  for (const u of users) {
    const scores = u.computedScores;
    if (scores.length === 0) continue;
    const avgTotalPeer = scores.reduce((a, s) => a + Number(s.total_peer), 0) / scores.length;
    // A CASU Anchor covering more than one field counts toward each of them.
    for (const field of fieldList(effectiveField(u, weekIds))) {
      if (!byField.has(field)) byField.set(field, { sum: 0, count: 0 });
      const entry = byField.get(field);
      entry.sum += avgTotalPeer;
      entry.count += 1;
    }
  }

  const standings = [...byField.entries()]
    .map(([field, { sum, count }]) => ({
      field,
      avgTotalPeer: Math.round((sum / count) * 100) / 100,
      memberCount: count,
    }))
    .sort((a, b) => b.avgTotalPeer - a.avgTotalPeer);

  return standings.map((s, i) => ({ ...s, rank: i + 1 }));
}

/**
 * Field-Wise Standing, drilled into ONE field — the individual ranked list
 * of every user in that field, for the same roles that see getFieldStandings
 * (Admin/CASU Lead/Project Lead, who have no personal field of their own).
 * Same averaging rule as getRankings: one or more week IDs, averaged per
 * person first.
 */
export async function getFieldMemberStandings(projectId, weekIds, field, scope) {
  const users = await prisma.user.findMany({
    where: {
      project_id: projectId,
      ...activeOrScoredWhere(weekIds),
      role: { not: ROLES.ADMIN },
      field: { not: null },
      ...roleFilterForScope(scope),
    },
    include: { computedScores: { where: { week_id: { in: weekIds } } } },
  });

  // A CASU Anchor's `field` may be comma-joined (covers more than one field),
  // so this can't be a plain Prisma equality filter — filter in application code.
  const inField = users.filter((u) => fieldList(effectiveField(u, weekIds)).includes(field));
  return rankByTotalPeer(averageScoresByUser(inField, weekIds));
}

const HALL_OF_RECOGNITION_ROLES = [ROLES.PROFILER, ROLES.GROUP_ANCHOR, ROLES.CASU_ANCHOR];

/**
 * Tracks every candidate currently tied for the best value of a "who's
 * #1" metric, instead of silently keeping only the first one seen. An
 * exact tie is common with small integer-ish metrics like these (avg tags
 * per response, % positive suggestions) — picking just one used to depend
 * on nothing more meaningful than the order rows came back from the
 * database, which looks like it means something (like a merit ranking)
 * but doesn't. Also used by Hall of Recognition below, where a tie for
 * Top Profiler/Group Anchor/CASU Anchor or Overall Star Performer is
 * common for the same reason.
 */
class LeaderTracker {
  constructor() {
    this.best = null;
    this.list = [];
  }
  consider(candidate, value) {
    if (this.best === null || value > this.best) {
      this.best = value;
      this.list = [candidate];
    } else if (value === this.best) {
      this.list.push(candidate);
    }
  }
}

/**
 * Hall of Recognition — per closed week (in order), EVERY Total Peer Score
 * scorer tied for the top of each of Profiler/Group Anchor/CASU Anchor
 * (irrespective of field, see LeaderTracker above — a tie is a real result,
 * not an arbitrary pick), plus — from the 2nd closed week onward — every
 * person tied for the top cross-role "Overall Star Performer": the highest
 * average role-normalized percentile over a TRAILING 3-CLOSED-WEEK WINDOW
 * (this week and the 2 before it, or fewer at the start of the cycle).
 * Each week, a person's raw Total Peer Score is first converted into a
 * percentile against only their own role's scores that week
 * (rolePercentileMap) — this is what lets the Overall Star Performer be
 * fairly compared across roles that are structurally scored by different,
 * more-or-less generous evaluator pools (see peerMapping.js).
 *
 * This used to average across EVERY closed week since the start of the
 * cycle, which made the title effectively permanent once someone built a
 * strong enough lead — checked against this project's real Week 1-10
 * data before switching: the all-time version never changed winner once
 * from Week 3 through Week 10, while a trailing-3-week window produced 2
 * genuine changes over that same span (and a trailing-4 window only 1) —
 * enough to let a recent standout week actually show up here, without
 * being so short a window that it just duplicates the weekly
 * Top Profiler/Group Anchor/CASU Anchor cards above. A person's average
 * is still over their own SCORED weeks within that window only (not
 * diluted by a week they weren't evaluated in), and the raw average Total
 * Peer Score over that same window is still carried alongside
 * (avgTotalPeer) for display, but the percentile average (avgPercentile)
 * is what actually decides the winner.
 */
const OVERALL_STAR_WINDOW_WEEKS = 3;

export async function getHallOfRecognition(projectId) {
  const closedWeeks = await prisma.week.findMany({
    where: { project_id: projectId, status: "closed" },
    orderBy: { week_number: "asc" },
  });
  if (closedWeeks.length === 0) return { weeks: [] };

  const weekIds = closedWeeks.map((w) => w.id);
  // No is_active filter: every row here already comes from a computed_scores
  // join scoped to a specific closed week, so having a score IS the
  // membership test for that week (mirrors getPeerScoreTrendComparison) —
  // someone who left the project after being that week's top scorer must
  // still show up in that week's already-published Hall of Recognition.
  const scores = await prisma.computedScore.findMany({
    where: {
      week_id: { in: weekIds },
      user: { project_id: projectId, role: { not: ROLES.ADMIN } },
    },
    include: { user: { select: { id: true, name: true, role: true, field: true, photo_url: true } } },
    orderBy: { user_id: "asc" }, // stable row order — LeaderTracker already handles ties correctly regardless, but a deterministic query is one less variable when debugging
  });

  const scoresByWeek = new Map();
  for (const s of scores) {
    if (!scoresByWeek.has(s.week_id)) scoresByWeek.set(s.week_id, []);
    scoresByWeek.get(s.week_id).push(s);
  }

  // user_id -> Map<closedWeekIndex, { totalPeer, percentile }> — sparse, one
  // entry per week that person actually has a score in, so a trailing
  // window can tell "not scored that week" apart from "scored 0".
  const history = new Map();
  const userInfo = new Map(); // user_id -> { name, role, field, photo_url }
  const weeksOut = [];

  closedWeeks.forEach((week, index) => {
    const weekScores = scoresByWeek.get(week.id) || [];
    const percentileByUserId = rolePercentileMap(
      weekScores,
      (s) => s.user.role,
      (s) => Number(s.total_peer),
      (s) => s.user.id
    );

    const topByRole = {};
    for (const role of HALL_OF_RECOGNITION_ROLES) {
      const inRole = weekScores.filter((s) => s.user.role === role);
      const tracker = new LeaderTracker();
      for (const s of inRole) {
        const totalPeer = Number(s.total_peer);
        tracker.consider(
          {
            id: s.user.id,
            name: s.user.name,
            field: s.field || s.user.field, // frozen at compute time; see getFieldHeatmap
            photo_url: s.user.photo_url,
            totalPeer,
          },
          totalPeer
        );
      }
      topByRole[role] = tracker.list;
    }

    for (const s of weekScores) {
      const uid = s.user.id;
      if (!userInfo.has(uid)) {
        userInfo.set(uid, { name: s.user.name, role: s.user.role, field: s.user.field, photo_url: s.user.photo_url });
      }
      if (!history.has(uid)) history.set(uid, new Map());
      history.get(uid).set(index, { totalPeer: Number(s.total_peer), percentile: percentileByUserId.get(uid) ?? 50 });
    }

    let overallStars = [];
    if (index >= 1) {
      // Can't look back further than the cycle itself has gone on so far —
      // same shrink-to-fit idea as Math.min(MIN_WEEKS_FOR_CROSS_ROLE_RANKING,
      // weekIds.length) in getRankings.
      const windowSize = Math.min(OVERALL_STAR_WINDOW_WEEKS, index + 1);
      const windowStart = index - windowSize + 1;
      const floor = Math.min(MIN_WEEKS_FOR_CROSS_ROLE_RANKING, windowSize);

      // Unlike the per-week Top Profiler/Group Anchor/CASU Anchor cards
      // (a raw-score tie there is a genuine, rare coincidence worth
      // showing honestly as a tie), a tied avgPercentile here usually
      // ISN'T a coincidence — whoever's #1 in their own role scores
      // exactly 100 that week no matter how dominant they were, so any
      // two people who are each their own role's consistent #1 for the
      // whole window will always average to a tied 100, regardless of
      // how different their actual numbers are. Overall Star Performer is
      // meant to be a single, decisive title, so ties are broken by the
      // raw avgTotalPeer behind that percentile (already computed, just
      // not the headline number on the card) before falling back to a
      // true tie — which only happens if both numbers match exactly.
      let bestPercentile = -Infinity;
      let bestTotalPeer = -Infinity;
      let candidates = [];

      for (const [uid, weekMap] of history) {
        const inWindow = [];
        for (let i = windowStart; i <= index; i++) {
          const rec = weekMap.get(i);
          if (rec) inWindow.push(rec);
        }
        // Same reasoning as MIN_WEEKS_FOR_CROSS_ROLE_RANKING in getRankings:
        // a single scored week within the window alone shouldn't be able to
        // crown someone Overall Star Performer.
        if (inWindow.length < floor) continue;

        const avgPercentile = round2(inWindow.reduce((a, r) => a + r.percentile, 0) / inWindow.length);
        const avgTotalPeer = round2(inWindow.reduce((a, r) => a + r.totalPeer, 0) / inWindow.length);
        const info = userInfo.get(uid);
        const candidate = { id: uid, name: info.name, role: info.role, field: info.field, photo_url: info.photo_url, avgPercentile, avgTotalPeer };

        if (avgPercentile > bestPercentile || (avgPercentile === bestPercentile && avgTotalPeer > bestTotalPeer)) {
          bestPercentile = avgPercentile;
          bestTotalPeer = avgTotalPeer;
          candidates = [candidate];
        } else if (avgPercentile === bestPercentile && avgTotalPeer === bestTotalPeer) {
          candidates.push(candidate);
        }
      }
      overallStars = candidates;
    }

    weeksOut.push({
      week: { id: week.id, label: week.label, week_number: week.week_number },
      topProfilers: topByRole[ROLES.PROFILER],
      topGroupAnchors: topByRole[ROLES.GROUP_ANCHOR],
      topCasuAnchors: topByRole[ROLES.CASU_ANCHOR],
      overallStars,
    });
  });

  return { weeks: weeksOut };
}

// How many separate times a user's portal session gets the confetti
// celebration for a given win before it goes quiet — see
// getRecognitionCelebration. Each "time" is each occasion the frontend
// re-opens the portal (a fresh page load/reload) while authenticated as
// that person, not a literal re-entry of credentials — the login token
// persists for days, so most visits never touch the credentials form at all.
export const MAX_CELEBRATION_SHOWS = 3;

// Per explicit instruction, this celebration doesn't apply retroactively —
// Weeks 1-10 already closed before this feature existed, so only Week 11
// onward is eligible. Guards the rare edge case too: if Week 11 (or later)
// is ever reopened for a correction, the "most recently closed" week would
// otherwise briefly fall back to Week 10 and wrongly start celebrating it.
const MIN_CELEBRATION_WEEK_NUMBER = 11;

/**
 * Portal-open-triggered confetti celebration: does `user` have a Hall of
 * Recognition win in the MOST RECENTLY closed week (Week 11 or later —
 * see MIN_CELEBRATION_WEEK_NUMBER), and if so, have they already seen the
 * celebration for it MAX_CELEBRATION_SHOWS times? Only the latest closed
 * week is ever considered — once a newer week closes, an older win simply
 * never comes up again here, which is what gives the celebration its
 * "valid until the next week's results" lifetime without any explicit
 * expiry.
 *
 * `countTowardCap: false` is for an Admin's "View Portal As" preview — the
 * Admin should still be able to see exactly what the celebration looks
 * like, every time they preview, but that's a preview, not the real person
 * logging in, so it must never consume one of their 3 real shows. Passing
 * false skips both the cap check and the read-modify-write entirely.
 */
export async function getRecognitionCelebration(projectId, userId, { countTowardCap = true } = {}) {
  const latestClosedWeek = await prisma.week.findFirst({
    where: { project_id: projectId, status: "closed" },
    orderBy: { week_number: "desc" },
  });
  if (!latestClosedWeek || latestClosedWeek.week_number < MIN_CELEBRATION_WEEK_NUMBER) return null;

  const { weeks } = await getHallOfRecognition(projectId);
  const latest = weeks[weeks.length - 1];
  if (!latest || latest.week.id !== latestClosedWeek.id) return null;

  const accolades = [];
  if (latest.topProfilers.some((p) => p.id === userId)) accolades.push("Top Profiler");
  if (latest.topGroupAnchors.some((p) => p.id === userId)) accolades.push("Top Group Anchor");
  if (latest.topCasuAnchors.some((p) => p.id === userId)) accolades.push("Top CASU Anchor");
  if (latest.overallStars.some((p) => p.id === userId)) accolades.push("Overall Star Performer");
  if (accolades.length === 0) return null;

  const weekSummary = { id: latestClosedWeek.id, label: latestClosedWeek.label, week_number: latestClosedWeek.week_number };

  if (!countTowardCap) {
    return { week: weekSummary, accolades, timesShown: null };
  }

  const existing = await prisma.recognitionCelebration.findUnique({
    where: { user_id_week_id: { user_id: userId, week_id: latestClosedWeek.id } },
  });
  if (existing && existing.times_shown >= MAX_CELEBRATION_SHOWS) return null;

  const updated = await prisma.recognitionCelebration.upsert({
    where: { user_id_week_id: { user_id: userId, week_id: latestClosedWeek.id } },
    create: { user_id: userId, week_id: latestClosedWeek.id, times_shown: 1 },
    update: { times_shown: { increment: 1 } },
  });

  return {
    week: weekSummary,
    accolades,
    timesShown: updated.times_shown,
  };
}

// A decline is only worth surfacing if it's an actual pattern, not one
// noisy week — at least 2 consecutive week-over-week drops (3 data points).
const DECLINE_MIN_STREAK = 2;

/**
 * Admin-only Dashboard signals — proactive, plain-English flags that would
 * otherwise only surface if an Admin happened to notice them while manually
 * reading Analytics: who is on a genuine multi-week decline, who is this
 * week's most-recognised/most-flagged person (or people — see
 * LeaderTracker; ties are common on these small integer-ish metrics and
 * every tied person is returned, not just whichever the query happened to
 * list first), and who has received the most positive vs. most
 * constructive-criticism suggestions over the whole cycle so far. Scoped
 * to every non-Admin user with at least one scored (open or closed) week.
 *
 * Nothing here is stored separately — it's computed on demand from the
 * same evaluations/computed_scores every other Analytics card reads,
 * which is itself frozen per week at close time (Section 5's data-
 * integrity design). asOfWeekId lets an Admin revisit what these signals
 * looked like as of an earlier week — the underlying data for a closed
 * week doesn't change, so recomputing it later gives the same answer it
 * would have at the time, with no need for a parallel snapshot table.
 * Defaults to the latest scored week (open, if one exists, else the most
 * recently closed one) when omitted or not found.
 */
export async function getDashboardSignals(projectId, asOfWeekId) {
  const allWeeks = await prisma.week.findMany({
    where: { project_id: projectId, status: { not: "upcoming" } },
    orderBy: { week_number: "asc" },
  });
  if (allWeeks.length === 0) {
    return { decliningPerformers: [], weeklyTagLeaders: null, suggestionLeaders: null, weeklySuggestionLeaders: null };
  }
  const targetWeek = (asOfWeekId && allWeeks.find((w) => w.id === asOfWeekId)) || allWeeks[allWeeks.length - 1];
  // Only weeks up to and including the one being revisited count — looking
  // back at Week 4's signals shouldn't pull in Week 5+ data that hadn't
  // happened yet as of that point.
  const weeks = allWeeks.filter((w) => w.week_number <= targetWeek.week_number);
  const weekIds = weeks.map((w) => w.id);
  const closedWeeks = weeks.filter((w) => w.status === "closed");
  const latestScoredWeek = targetWeek;

  // ---- 1. Declining performers ----
  const scores = await prisma.computedScore.findMany({
    where: { week_id: { in: weekIds }, user: { project_id: projectId, role: { not: ROLES.ADMIN } } },
    include: { user: { select: { id: true, name: true, role: true, field: true } }, week: true },
    orderBy: { week: { week_number: "asc" } },
  });
  const scoresByUser = new Map();
  for (const s of scores) {
    // A week with zero peer responses so far isn't a real "0" data point —
    // it's just a freshly-opened week nobody has evaluated this person for
    // yet (computeRow reports total_peer 0 until the first peer response
    // lands). Counting that as a "decline to 0" would be a false alarm.
    if (s.peer_count === 0) continue;
    if (!scoresByUser.has(s.user.id)) scoresByUser.set(s.user.id, { user: s.user, rows: [] });
    scoresByUser.get(s.user.id).rows.push({ weekLabel: s.week.label, totalPeer: Number(s.total_peer) });
  }
  const decliningPerformers = [];
  for (const { user, rows } of scoresByUser.values()) {
    if (rows.length < DECLINE_MIN_STREAK + 1) continue;
    const recent = rows.slice(-(DECLINE_MIN_STREAK + 1));
    const isDeclining = recent.every((r, i) => i === 0 || r.totalPeer < recent[i - 1].totalPeer);
    if (!isDeclining) continue;
    decliningPerformers.push({
      id: user.id,
      name: user.name,
      role: user.role,
      field: user.field,
      recentWeeks: recent.map((r) => ({ week: r.weekLabel, totalPeer: r.totalPeer })),
    });
  }
  decliningPerformers.sort(
    (a, b) => a.recentWeeks[a.recentWeeks.length - 1].totalPeer - b.recentWeeks[b.recentWeeks.length - 1].totalPeer
  );

  // ---- 2. This week's most-recognised / most-flagged, by tag count ----
  // Raw tag totals would just crown whoever has the most evaluators — a
  // Project Lead is mapped to every field's Group Anchor plus the CASU
  // Lead(s) (peerMapping.js), so they can easily receive 3-4x the peer
  // responses a Profiler does, and each response can carry up to 3 tags
  // (Change 4, questionnaire redesign). Comparing fairly across roles with
  // very different evaluator counts means averaging tags PER response
  // received, not summing them — and requiring a minimum number of
  // responses so one or two early submissions can't produce a noisy 3.0
  // average. This is the same fix in spirit as the "average the person,
  // then average the group" rule the rest of Team-Wide Analytics already
  // uses to avoid double-weighting.
  const MIN_RESPONSES_FOR_TAG_LEADER = 5;
  const tagWeekScores = await prisma.computedScore.findMany({
    where: { week_id: latestScoredWeek.id, user: { project_id: projectId, role: { not: ROLES.ADMIN } } },
    select: {
      user: {
        select: {
          id: true,
          name: true,
          role: true,
          field: true,
          evaluationsReceived: {
            where: { week_id: latestScoredWeek.id, eval_type: "peer" },
            select: { strengths_tags: true, weakness_tags: true },
          },
        },
      },
    },
  });
  const topStrengthTagUsers = new LeaderTracker();
  const topWeaknessTagUsers = new LeaderTracker();
  for (const { user } of tagWeekScores) {
    const responseCount = user.evaluationsReceived.length;
    if (responseCount < MIN_RESPONSES_FOR_TAG_LEADER) continue;
    const strengthCount = user.evaluationsReceived.reduce((a, e) => a + excludeNoneTag(e.strengths_tags).length, 0);
    const weaknessCount = user.evaluationsReceived.reduce((a, e) => a + excludeNoneTag(e.weakness_tags).length, 0);
    const strengthAvg = round2(strengthCount / responseCount);
    const weaknessAvg = round2(weaknessCount / responseCount);
    const base = { id: user.id, name: user.name, role: user.role, field: user.field, responseCount };
    if (strengthCount > 0) topStrengthTagUsers.consider({ ...base, avgPerResponse: strengthAvg, totalCount: strengthCount }, strengthAvg);
    if (weaknessCount > 0) topWeaknessTagUsers.consider({ ...base, avgPerResponse: weaknessAvg, totalCount: weaknessCount }, weaknessAvg);
  }
  const weeklyTagLeaders = {
    week: { id: latestScoredWeek.id, label: latestScoredWeek.label, week_number: latestScoredWeek.week_number },
    minResponses: MIN_RESPONSES_FOR_TAG_LEADER,
    // Arrays, not single objects: an exact tie (common with small integer
    // averages like these) surfaces every tied person instead of picking
    // one arbitrarily. null when nobody qualified at all.
    mostStrengthTags: topStrengthTagUsers.list.length ? topStrengthTagUsers.list : null,
    mostWeaknessTags: topWeaknessTagUsers.list.length ? topWeaknessTagUsers.list : null,
  };

  // ---- 3. Positive vs. critical peer suggestions received, per recipient ----
  // Same evaluator-count issue as the tags above: a raw count of "positive"
  // or "critical" suggestions favors whoever has the most peers writing
  // them in the first place. Ranked by SHARE of a person's own substantive
  // suggestions instead (positiveCount / (positiveCount + criticalCount)),
  // with a minimum sample size so a single response can't read as "100%
  // positive." Computed once for the latest scored week alone, and once
  // pooled across every week so far, since Admins want both cuts.
  const MIN_SUGGESTIONS_FOR_LEADER = 5;
  function computeSuggestionLeaders(users, weekIdsForCount) {
    const topPositiveUsers = new LeaderTracker();
    const topCriticalUsers = new LeaderTracker();
    for (const user of users) {
      let positiveCount = 0;
      let criticalCount = 0;
      for (const e of user.evaluationsReceived) {
        const text = e.improvement_suggestion;
        if (!text) continue;
        if (isNonSubstantive(tokenizeSuggestion(text))) continue;
        if (hasActionableSignal(text)) criticalCount += 1;
        else positiveCount += 1;
      }
      const substantiveTotal = positiveCount + criticalCount;
      if (substantiveTotal < MIN_SUGGESTIONS_FOR_LEADER) continue;
      const positivePct = Math.round((positiveCount / substantiveTotal) * 100);
      const criticalPct = 100 - positivePct;
      const base = { id: user.id, name: user.name, role: user.role, field: user.field, substantiveTotal };
      topPositiveUsers.consider({ ...base, pct: positivePct, count: positiveCount }, positivePct);
      topCriticalUsers.consider({ ...base, pct: criticalPct, count: criticalCount }, criticalPct);
    }
    return {
      weeksCounted: weekIdsForCount.length,
      minSubstantiveSuggestions: MIN_SUGGESTIONS_FOR_LEADER,
      // Arrays, not single objects — see the tag-leader comment above on why.
      mostPositive: topPositiveUsers.list.length ? topPositiveUsers.list : null,
      mostCritical: topCriticalUsers.list.length ? topCriticalUsers.list : null,
    };
  }

  const suggestionUserSelect = {
    id: true,
    name: true,
    role: true,
    field: true,
  };
  const [cycleSuggestionUsers, weekSuggestionUsers] = await Promise.all([
    prisma.user.findMany({
      where: { project_id: projectId, role: { not: ROLES.ADMIN }, ...activeOrScoredWhere(weekIds) },
      select: { ...suggestionUserSelect, evaluationsReceived: { where: { week_id: { in: weekIds }, eval_type: "peer" }, select: { improvement_suggestion: true } } },
    }),
    prisma.user.findMany({
      where: { project_id: projectId, role: { not: ROLES.ADMIN }, ...activeOrScoredWhere([latestScoredWeek.id]) },
      select: { ...suggestionUserSelect, evaluationsReceived: { where: { week_id: latestScoredWeek.id, eval_type: "peer" }, select: { improvement_suggestion: true } } },
    }),
  ]);
  const suggestionLeaders = computeSuggestionLeaders(cycleSuggestionUsers, weekIds);
  const weeklySuggestionLeaders = {
    week: { id: latestScoredWeek.id, label: latestScoredWeek.label, week_number: latestScoredWeek.week_number },
    ...computeSuggestionLeaders(weekSuggestionUsers, [latestScoredWeek.id]),
  };

  return { decliningPerformers, weeklyTagLeaders, suggestionLeaders, weeklySuggestionLeaders };
}

const PROFILING_TEAM_ROLES = [ROLES.PROFILER, ROLES.GROUP_ANCHOR, ROLES.PROJECT_LEAD];
const CASU_ROLES = [ROLES.CASU_ANCHOR, ROLES.CASU_LEAD];
const MIN_SIGNAL_FOR_TRAIT_PROFILE = 5;

/**
 * §4.6.NEW Individual Trait Profiles — per person, how peers actually
 * describe and rate them: tag balance (how often they're picked as a
 * strength vs. a weakness), suggestion tone (does the written "most
 * impactful action" feedback read as positive or critical), and how their
 * own 7-parameter average compares to their own field's average (not a
 * team-wide percentile — see getFieldHeatmap for the two-step convention
 * this reuses). `combined` blends tag balance and suggestion tone into one
 * 0-100 "% positive" figure, used to rank mostPositive/mostCritical.
 * Requires at least MIN_SIGNAL_FOR_TRAIT_PROFILE combined tag or
 * suggestion data points — otherwise there's too little signal to say
 * anything meaningful about the person.
 */
export async function getIndividualTraits(projectId, weekIds, scope, field) {
  const [users, heatmap] = await Promise.all([
    filterByField(
      await prisma.user.findMany({
        where: { project_id: projectId, ...activeOrScoredWhere(weekIds), role: { not: ROLES.ADMIN }, ...roleFilterForScope(scope) },
        include: {
          computedScores: { where: { week_id: { in: weekIds } } },
          evaluationsReceived: {
            where: { week_id: { in: weekIds }, eval_type: "peer" },
            select: { strengths_tags: true, weakness_tags: true, improvement_suggestion: true },
          },
        },
      }),
      weekIds,
      field
    ),
    getFieldHeatmap(projectId, weekIds, scope),
  ]);
  const fieldAvgByField = Object.fromEntries(heatmap.map((r) => [r.field, r]));

  const profiles = [];
  for (const u of users) {
    const scores = u.computedScores;
    if (scores.length === 0) continue;
    const ownParams = Object.fromEntries(
      PARAM_FIELDS.map((p) => [p.label, scores.reduce((a, s) => a + Number(s[`${p.key}_peer`]), 0) / scores.length])
    );
    const fields = fieldList(effectiveField(u, weekIds));
    const fieldAvgRow = fieldAvgByField[fields[0]];
    const fieldAvgParams = fieldAvgRow || ownParams;
    const devs = PARAM_FIELDS.map((p) => ({ param: p.label, dev: ownParams[p.label] - fieldAvgParams[p.label] }));
    devs.sort((a, b) => b.dev - a.dev);
    const meanDev = devs.reduce((s, d) => s + d.dev, 0) / devs.length;
    const spread = devs[0].dev - devs[devs.length - 1].dev;

    const strengthFreq = {};
    const weaknessFreq = {};
    let strengthCount = 0;
    let weaknessCount = 0;
    let posCount = 0;
    let critCount = 0;
    const posTexts = [];
    const critTexts = [];
    for (const e of u.evaluationsReceived) {
      for (const t of excludeNoneTag(e.strengths_tags)) {
        strengthFreq[t] = (strengthFreq[t] || 0) + 1;
        strengthCount += 1;
      }
      for (const t of excludeNoneTag(e.weakness_tags)) {
        weaknessFreq[t] = (weaknessFreq[t] || 0) + 1;
        weaknessCount += 1;
      }
      const text = e.improvement_suggestion;
      if (!text || isNonSubstantive(tokenizeSuggestion(text))) continue;
      if (hasActionableSignal(text) || suggestionTone(text) === "negative") {
        critCount += 1;
        critTexts.push(text);
      } else {
        posCount += 1;
        posTexts.push(text);
      }
    }
    const tagTotal = strengthCount + weaknessCount;
    const suggTotal = posCount + critCount;
    if (tagTotal < MIN_SIGNAL_FOR_TRAIT_PROFILE && suggTotal < MIN_SIGNAL_FOR_TRAIT_PROFILE) continue;
    const tagShare = tagTotal ? strengthCount / tagTotal : null;
    const suggShare = suggTotal ? posCount / suggTotal : null;
    const parts = [tagShare, suggShare].filter((x) => x !== null);
    const combined = Math.round((parts.reduce((a, b) => a + b, 0) / parts.length) * 100);

    profiles.push({
      id: u.id,
      name: u.name,
      role: u.role,
      field: fields[0] || null,
      strengthCount,
      weaknessCount,
      posCount,
      critCount,
      combined,
      topStrengths: Object.entries(strengthFreq).sort((a, b) => b[1] - a[1]).slice(0, 2),
      topWeaknesses: Object.entries(weaknessFreq).sort((a, b) => b[1] - a[1]).slice(0, 2),
      posTexts: posTexts.slice(0, 3),
      critTexts: critTexts.slice(0, 3),
      ownParams: Object.fromEntries(Object.entries(ownParams).map(([k, v]) => [k, Math.round(v * 100) / 100])),
      fieldAvgParams: Object.fromEntries(Object.entries(fieldAvgParams).map(([k, v]) => [k, Math.round(v * 100) / 100])),
      meanDev: Math.round(meanDev * 100) / 100,
      spread: Math.round(spread * 100) / 100,
      strongestParam: devs[0],
      weakestParam: devs[devs.length - 1],
    });
  }

  const byCombinedDesc = [...profiles].sort((a, b) => b.combined - a.combined);
  const byCombinedAsc = [...profiles].sort((a, b) => a.combined - b.combined);
  return {
    mostPositive: byCombinedDesc.slice(0, 5),
    mostCritical: byCombinedAsc.slice(0, 5),
    all: byCombinedDesc,
  };
}

/**
 * §4.6.NEW CASU Feedback for the Profiling Team — what CASU Anchors/Leads
 * specifically say about Profilers/Group Anchors/Project Leads, per field.
 * Respects the real evaluation structure: CASU Anchors evaluate Profilers
 * and Group Anchors in their own field; CASU Leads evaluate Project Leads
 * and Group Anchors, but never Profilers directly (see peer-mapping rules)
 * — that pairing genuinely has zero data, not a bug.
 */
export async function getCasuFeedbackForProfilingTeam(projectId, weekIds) {
  const rows = await prisma.evaluation.findMany({
    where: {
      eval_type: "peer",
      week_id: { in: weekIds },
      evaluator: { project_id: projectId, role: { in: CASU_ROLES } },
      evaluatee: { role: { in: PROFILING_TEAM_ROLES } },
    },
    select: {
      strengths_tags: true,
      weakness_tags: true,
      improvement_suggestion: true,
      evaluator: { select: { role: true } },
      evaluatee: { select: { id: true, name: true, role: true, field: true } },
    },
  });

  const pairCounts = {};
  const byUser = new Map();
  for (const r of rows) {
    const pairKey = `${r.evaluator.role}->${r.evaluatee.role}`;
    pairCounts[pairKey] = (pairCounts[pairKey] || 0) + 1;
    const id = r.evaluatee.id;
    if (!byUser.has(id)) {
      byUser.set(id, { user: r.evaluatee, strengthCount: 0, weaknessCount: 0, posCount: 0, critCount: 0, posTexts: [], critTexts: [] });
    }
    const rec = byUser.get(id);
    rec.strengthCount += excludeNoneTag(r.strengths_tags).length;
    rec.weaknessCount += excludeNoneTag(r.weakness_tags).length;
    const text = r.improvement_suggestion;
    if (text && !isNonSubstantive(tokenizeSuggestion(text))) {
      if (hasActionableSignal(text) || suggestionTone(text) === "negative") {
        rec.critCount += 1;
        rec.critTexts.push(text);
      } else {
        rec.posCount += 1;
        rec.posTexts.push(text);
      }
    }
  }

  const people = [];
  for (const rec of byUser.values()) {
    const tagTotal = rec.strengthCount + rec.weaknessCount;
    const suggTotal = rec.posCount + rec.critCount;
    if (tagTotal < 2 && suggTotal < 2) continue;
    const tagShare = tagTotal ? rec.strengthCount / tagTotal : null;
    const suggShare = suggTotal ? rec.posCount / suggTotal : null;
    const parts = [tagShare, suggShare].filter((x) => x !== null);
    const combined = Math.round((parts.reduce((a, b) => a + b, 0) / parts.length) * 100);
    people.push({
      id: rec.user.id,
      name: rec.user.name,
      role: rec.user.role,
      field: rec.user.field,
      combined,
      posTexts: rec.posTexts.slice(0, 3),
      critTexts: rec.critTexts.slice(0, 3),
    });
  }

  const byField = new Map();
  for (const p of people) {
    for (const f of fieldList(p.field)) {
      if (!byField.has(f)) byField.set(f, []);
      byField.get(f).push(p);
    }
  }
  const fields = [...byField.entries()].map(([field, list]) => {
    const sorted = [...list].sort((a, b) => b.combined - a.combined);
    return {
      field,
      memberCount: list.length,
      overallPositivePct: Math.round(list.reduce((a, p) => a + p.combined, 0) / list.length),
      mostAppreciated: sorted[0],
      mostCriticized: sorted[sorted.length - 1],
    };
  });
  fields.sort((a, b) => b.overallPositivePct - a.overallPositivePct);

  return {
    totalEvaluations: rows.length,
    pairCounts,
    fields,
  };
}

const RECOVERY_MIN_WEEKS = 2;

/**
 * §4.6.NEW Recovery After a Dip — of every week-over-week drop in a
 * person's own Total Peer Score (within the selected week range), what
 * share recovered (came back up) the very next week they were scored.
 * "Recovered" is deliberately just "went up next time," not a causal
 * claim about why — see the mid-cycle deck's framing of this same stat.
 */
export async function getRecoveryAfterDip(projectId, weekIds, scope) {
  const weeks = await prisma.week.findMany({
    where: { id: { in: weekIds }, project_id: projectId },
    orderBy: { week_number: "asc" },
  });
  if (weeks.length < RECOVERY_MIN_WEEKS) {
    return { dipCount: 0, recoveredCount: 0, recoveryPct: null, weeksCounted: weeks.length, userSeries: [] };
  }
  const weekMeta = new Map(weeks.map((w) => [w.id, { label: w.label, weekNumber: w.week_number }]));

  const users = await prisma.user.findMany({
    where: { project_id: projectId, ...activeOrScoredWhere(weekIds), role: { not: ROLES.ADMIN }, ...roleFilterForScope(scope) },
    include: { computedScores: { where: { week_id: { in: weekIds } } } },
  });

  let dipCount = 0;
  let recoveredCount = 0;
  const userSeries = [];
  for (const u of users) {
    const series = u.computedScores
      .map((s) => ({ weekId: s.week_id, weekNumber: weekMeta.get(s.week_id)?.weekNumber, label: weekMeta.get(s.week_id)?.label, totalPeer: Number(s.total_peer) }))
      .filter((p) => p.weekNumber !== undefined)
      .sort((a, b) => a.weekNumber - b.weekNumber);
    if (series.length < RECOVERY_MIN_WEEKS) continue;

    const dips = [];
    for (let i = 1; i < series.length; i++) {
      if (series[i].totalPeer >= series[i - 1].totalPeer) continue;
      dipCount += 1;
      const next = series[i + 1];
      const recovered = next ? next.totalPeer > series[i].totalPeer : false;
      if (recovered) recoveredCount += 1;
      dips.push({ atWeekNumber: series[i].weekNumber, recovered });
    }
    userSeries.push({ id: u.id, name: u.name, role: u.role, field: u.field, series, dips });
  }

  return {
    dipCount,
    recoveredCount,
    recoveryPct: dipCount > 0 ? Math.round((recoveredCount / dipCount) * 100) : null,
    weeksCounted: weeks.length,
    userSeries,
  };
}
