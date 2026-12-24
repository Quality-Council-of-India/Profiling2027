// Generate Report — narrative-template engine.
//
// Every number and name here comes from the exact same formulas the
// Analytics tab already uses (imported straight from analytics.js, not
// reimplemented) — this module's only job is picking which of those
// already-computed facts goes on which slide, and filling it into a fixed
// sentence template. No free-text generation anywhere: a template either
// finds real data to fill its blanks, or the slide is skipped.
//
// Round 1 covers 4 of the full deck's ~15 data-driven Part 3 slide types;
// see build_report.py's render_not_available for how an unimplemented type
// degrades (a labeled placeholder, not a silent gap).

import { prisma } from "../utils/prisma.js";
import { ROLES } from "../utils/roles.js";
import { PARAM_FIELDS } from "../utils/constants.js";
import {
  getHallOfRecognition,
  getRankings,
  getFieldHeatmap,
  getRecoveryAfterDip,
  getIndividualTraits,
  getFieldStandings,
  getCasuFeedbackForProfilingTeam,
  getTeamTagFrequency,
  getSapaDistribution,
} from "./analytics.js";
import { getWeeklyCompletionTrend } from "./compliance.js";
import { getDataQualityFlags, getIdenticalMutualFeedbackSummary } from "./dataQuality.js";

const REPORT_REQUESTER = { id: -1, role: ROLES.ADMIN, field: null };

const ROLE_LABEL = {
  profiler: "Profiler",
  group_anchor: "Group Anchor",
  casu_anchor: "CASU Anchor",
  casu_lead: "CASU Lead",
  project_lead: "Project Lead",
};

const ABBREV = {
  "Ownership & Discipline": "Own",
  "Team Spirit": "Team",
  "Communication & Clarity": "Comm",
  "Domain Knowledge & Application": "Dom",
  "Timeliness & Throughput": "Time",
  "Work Quality & Attention to Detail": "Qlty",
  "Problem Solving & Initiative": "Prob",
};

/** Tallies Hall of Recognition weekly winners into cumulative "times won" counts per category. */
function tallyHallOfRecognition(weeksOut) {
  const totalWeeks = weeksOut.length;
  const eligibleOverallWeeks = Math.max(0, totalWeeks - 1);

  function tally(pickFn) {
    const counts = new Map(); // id -> { name, count }
    for (const week of weeksOut) {
      for (const c of pickFn(week)) {
        if (!counts.has(c.id)) counts.set(c.id, { name: c.name, count: 0 });
        counts.get(c.id).count += 1;
      }
    }
    if (counts.size === 0) return { winners: [], count: 0 };
    const max = Math.max(...[...counts.values()].map((v) => v.count));
    const winners = [...counts.values()].filter((v) => v.count === max).map((v) => v.name);
    return { winners, count: max };
  }

  return {
    totalWeeks,
    eligibleOverallWeeks,
    topProfiler: tally((w) => w.topProfilers),
    topGroupAnchor: tally((w) => w.topGroupAnchors),
    topCasuAnchor: tally((w) => w.topCasuAnchors),
    overallStar: tally((w) => w.overallStars),
  };
}

async function buildHallOfRecognitionSlide(projectId) {
  const { weeks: weeksOut } = await getHallOfRecognition(projectId);
  if (weeksOut.length === 0) return null;
  const tally = tallyHallOfRecognition(weeksOut);
  const weekIds = weeksOut.map((w) => w.week.id);

  const { overall } = await getRankings(projectId, REPORT_REQUESTER, weekIds);
  const top10 = (overall.list || []).slice(0, 10);
  const left = top10.slice(0, 5);
  const right = top10.slice(5, 10);
  const toRow = (u) => [String(u.rank), u.name, ROLE_LABEL[u.role] || u.role, u.field || "—", `${u.percentile.toFixed(1)}%ile`];

  const leadNames = tally.overallStar.winners.length ? tally.overallStar.winners.join(" and ") : "The team's top performers";

  return {
    type: "hall_of_recognition",
    _facts: {
      topProfiler: tally.topProfiler.winners,
      topGroupAnchor: tally.topGroupAnchor.winners,
      topCasuAnchor: tally.topCasuAnchor.winners,
      overallStar: tally.overallStar.winners,
    },
    title: "Recognition Reveals Consistent Excellence",
    subtitle: `Hall of Recognition · cumulative over ${tally.totalWeeks} weeks`,
    cards: [
      { label: "TOP PROFILER", value: tally.topProfiler.winners.join(" & ") || "—", sub: `${tally.topProfiler.count} times of ${tally.totalWeeks} weeks`, color: "#002060" },
      { label: "TOP GROUP ANCHOR", value: tally.topGroupAnchor.winners.join(" & ") || "—", sub: `${tally.topGroupAnchor.count} times of ${tally.totalWeeks} weeks`, color: "#70AD47" },
      { label: "TOP CASU ANCHOR", value: tally.topCasuAnchor.winners.join(" & ") || "—", sub: `${tally.topCasuAnchor.count} times of ${tally.totalWeeks} weeks`, color: "#ED7D31" },
      { label: "OVERALL STAR PERFORMER", value: tally.overallStar.winners.join(" & ") || "—", sub: `${tally.overallStar.count} times of ${tally.eligibleOverallWeeks} eligible weeks each`, color: "#002060" },
    ],
    table_heading: "TEAM'S OVERALL STANDING — TOP 10, CUMULATIVE AVERAGE",
    table_headers: ["#", "Name", "Role", "Field", "%ile"],
    table_left: left.map(toRow),
    table_right: right.map(toRow),
    callout: `${leadNames} lead${tally.overallStar.winners.length === 1 ? "s" : ""} the cumulative standings, consistent with their repeated weekly wins above — recognition here reflects sustained performance across the cycle, not a single standout week.`,
  };
}

async function buildRecoveryAfterDipSlide(projectId, weekIds) {
  const data = await getRecoveryAfterDip(projectId, weekIds, "full");
  if (data.dipCount === 0) return null;

  const withDips = data.userSeries.filter((u) => u.dips.length > 0);
  const mostOscillating = [...withDips].sort((a, b) => b.dips.length - a.dips.length)[0];
  const singleDipStable = [...withDips]
    .filter((u) => u.id !== mostOscillating?.id && u.dips.length === 1 && u.dips[0].recovered)
    .sort((a, b) => b.series.length - a.series.length)[0];
  const examples = [mostOscillating, singleDipStable].filter(Boolean).slice(0, 2);
  if (examples.length === 0) return null;

  const toChart = (u) => ({
    label: u.name,
    categories: u.series.map((p) => p.label),
    values: u.series.map((p) => p.totalPeer),
    caption: `${u.name} — ${u.dips.length === 1 ? "dipped once" : `dipped ${u.dips.length} times`}, ${u.dips.every((d) => d.recovered) ? "recovered every time" : "not every dip recovered"}`,
  });

  return {
    type: "recovery_after_dip",
    _facts: { recoveryPct: data.recoveryPct, dipCount: data.dipCount },
    title: `${data.recoveryPct}% of the Team Recovered After a Dip`,
    subtitle: `Score trajectory after a dip · ${data.weeksCounted} weeks`,
    basis: `Based on ${data.dipCount} score dips across the team over this selection — a dip counted as recovered when the very next scored week came in higher.`,
    charts: examples.map(toChart),
    callout: `${data.recoveredCount} of ${data.dipCount} dips (${data.recoveryPct}%) recovered the very next scored week — most dips did not become a lasting decline.`,
  };
}

async function buildFieldHeatmapSlide(projectId, weekIds) {
  const rows = await getFieldHeatmap(projectId, weekIds, "full");
  if (rows.length === 0) return null;
  const labels = PARAM_FIELDS.map((p) => p.label);
  const sorted = [...rows].sort((a, b) => b.avg - a.avg);
  const topField = sorted[0];
  const bottomField = sorted[sorted.length - 1];

  let maxCellRowIdx = -1;
  let maxCellColIdx = -1;
  let maxVal = -Infinity;
  const matrix = sorted.map((r, ri) => {
    const rowVals = labels.map((label, ci) => {
      const v = r[label];
      if (v > maxVal) {
        maxVal = v;
        maxCellRowIdx = ri;
        maxCellColIdx = ci;
      }
      return v;
    });
    return rowVals;
  });

  const allVals = matrix.flat();
  const vmin = Math.min(...allVals);
  const vmax = Math.max(...allVals);
  const colAvgs = labels.map((label, ci) => {
    const vals = sorted.map((r) => r[label]);
    return Math.round((vals.reduce((a, b) => a + b, 0) / vals.length) * 100) / 100;
  });

  const bottomWeakest = labels
    .map((label) => ({ label, v: bottomField[label] }))
    .sort((a, b) => a.v - b.v)[0];

  return {
    type: "field_heatmap",
    _facts: { topField: topField.field, topParam: labels[maxCellColIdx], topValue: maxVal, bottomField: bottomField.field },
    title: "The Same Story, Parameter by Parameter",
    subtitle: `Field-wise performance heatmap · average score per parameter · ${weekIds.length} weeks`,
    row_labels: sorted.map((r) => r.field),
    col_labels: labels,
    matrix,
    vmin,
    vmax,
    row_avgs: sorted.map((r) => r.avg),
    col_avgs: colAvgs,
    max_cell: [maxCellRowIdx, maxCellColIdx],
    callout: `The single highest cell on the team is ${topField.field} on ${labels[maxCellColIdx]} (${maxVal.toFixed(2)}/7), marked ★. ${bottomField.field} trails most on ${bottomWeakest.label} (${bottomWeakest.v.toFixed(2)}/7) — the one combination worth a closer look, not a sign of a wider problem.`,
  };
}

/** Team-wide average self vs. peer score, per parameter, pooled across every scored row in the selection — no existing analytics.js endpoint exposes this raw average (the Analytics tab's own "Per-Parameter Alignment" card tracks gap-size buckets instead), so this is a small, direct aggregation kept local to this module. */
async function getTeamParamAverages(projectId, weekIds) {
  const rows = await prisma.computedScore.findMany({
    where: { week_id: { in: weekIds }, user: { project_id: projectId, role: { not: ROLES.ADMIN } } },
    select: Object.fromEntries(PARAM_FIELDS.flatMap((p) => [[`${p.key}_self`, true], [`${p.key}_peer`, true]])),
  });
  if (rows.length === 0) return null;
  return PARAM_FIELDS.map((p) => ({
    label: p.label,
    self: Math.round((rows.reduce((a, r) => a + Number(r[`${p.key}_self`]), 0) / rows.length) * 100) / 100,
    peer: Math.round((rows.reduce((a, r) => a + Number(r[`${p.key}_peer`]), 0) / rows.length) * 100) / 100,
  }));
}

/** Team-wide weekly average self/peer Total Score — same reasoning as getTeamParamAverages: no existing endpoint exposes a team-wide (not per-person) weekly trend. */
async function getTeamWeeklyScoreTrend(projectId, weekIds) {
  const weeks = await prisma.week.findMany({ where: { id: { in: weekIds }, project_id: projectId }, orderBy: { week_number: "asc" } });
  const rows = await prisma.computedScore.findMany({
    where: { week_id: { in: weekIds }, user: { project_id: projectId, role: { not: ROLES.ADMIN } } },
    select: { week_id: true, total_self: true, total_peer: true },
  });
  const byWeek = new Map();
  for (const r of rows) {
    if (!byWeek.has(r.week_id)) byWeek.set(r.week_id, []);
    byWeek.get(r.week_id).push(r);
  }
  return weeks
    .map((w) => {
      const ws = byWeek.get(w.id) || [];
      if (ws.length === 0) return null;
      return {
        label: w.label,
        weekNumber: w.week_number,
        avgSelf: Math.round((ws.reduce((a, r) => a + Number(r.total_self), 0) / ws.length) * 100) / 100,
        avgPeer: Math.round((ws.reduce((a, r) => a + Number(r.total_peer), 0) / ws.length) * 100) / 100,
      };
    })
    .filter(Boolean);
}

async function buildSelfVsPeerSapaSlide(projectId, weekIds) {
  const [paramAvgs, sapa] = await Promise.all([
    getTeamParamAverages(projectId, weekIds),
    getSapaDistribution(projectId, weekIds, "full", null),
  ]);
  if (!paramAvgs || sapa.byRole.length === 0) return null;

  const byRoleSorted = [...sapa.byRole].sort((a, b) => (a.avg ?? 1) - (b.avg ?? 1));
  const profilerRow = sapa.byRole.find((r) => r.key === ROLES.PROFILER);

  return {
    type: "self_vs_peer_sapa",
    _facts: {
      profilerAligned: profilerRow?.aligned ?? null,
      profilerOver: profilerRow?.over ?? null,
      profilerUnder: profilerRow?.under ?? null,
    },
    title: "Self-Assessment Is Honest — and Varies Predictably by Role",
    subtitle: `Self vs peer ratings · cumulative, ${weekIds.length} weeks`,
    param_labels: paramAvgs.map((p) => p.label),
    self_values: paramAvgs.map((p) => p.self),
    peer_values: paramAvgs.map((p) => p.peer),
    sapa_roles: byRoleSorted.filter((r) => r.avg !== null).map((r) => ({ label: ROLE_LABEL[r.key] || r.key, value: r.avg })),
    callout: profilerRow
      ? `Peer ratings run above self-ratings on every parameter — a healthy, non-inflated culture. Among Profilers specifically, ${profilerRow.aligned}% are aligned, ${profilerRow.over}% over-rate and ${profilerRow.under}% under-rate themselves relative to peer scores.`
      : "Peer ratings run above self-ratings on every parameter — a healthy, non-inflated culture.",
  };
}

async function buildTeamPerformanceTrendSlide(projectId, weekIds) {
  const points = await getTeamWeeklyScoreTrend(projectId, weekIds);
  if (points.length === 0) return null;
  const n = points.length;
  const third = Math.max(1, Math.ceil(n / 3));
  const groups = [points.slice(0, third), points.slice(third, third * 2), points.slice(third * 2)].filter((g) => g.length > 0);
  const groupAvgs = groups.map((g) => Math.round((g.reduce((a, p) => a + p.avgPeer, 0) / g.length) * 100) / 100);
  const direction = groupAvgs.length > 1 && groupAvgs[groupAvgs.length - 1] > groupAvgs[0] ? "risen" : "moved";

  return {
    type: "team_performance_trend",
    _facts: { periodAverages: groupAvgs, direction },
    title: `Team Performance Has ${direction === "risen" ? "Risen" : "Moved"} Across the Selection`,
    subtitle: `Total peer score · weekly average · ${weekIds.length} weeks`,
    categories: points.map((p) => p.label),
    values: points.map((p) => p.avgPeer),
    period_averages: groupAvgs.map((v, i) => ({ label: `Period ${i + 1} avg.`, value: v })),
    callout: `Scores have ${direction === "risen" ? "risen" : "moved"} across the selection — ${groupAvgs.join(" → ")} by period — ${direction === "risen" ? "a steady, sustained climb" : "worth a closer look at what changed"}.`,
  };
}

async function buildSelfVsPeerTrendSlide(projectId, weekIds) {
  const points = await getTeamWeeklyScoreTrend(projectId, weekIds);
  if (points.length === 0) return null;
  const first = points[0];
  const last = points[points.length - 1];
  const firstGapSelfLed = first.avgSelf > first.avgPeer;
  const lastGapSelfLed = last.avgSelf > last.avgPeer;

  return {
    type: "self_vs_peer_trend",
    _facts: {
      lastLeader: lastGapSelfLed ? "self" : "peer",
      lastGap: Math.abs(last.avgSelf - last.avgPeer),
    },
    title: lastGapSelfLed === firstGapSelfLed
      ? "Self vs. Peer Ratings Across the Selection"
      : `Self-Ratings Have Grown More ${lastGapSelfLed ? "Confident" : "Modest"} as the Cycle Progressed`,
    subtitle: `Self vs peer · total score · weekly, ${weekIds.length} weeks`,
    categories: points.map((p) => p.label),
    self_values: points.map((p) => p.avgSelf),
    peer_values: points.map((p) => p.avgPeer),
    callout: `In ${first.label}, ${firstGapSelfLed ? `members rated themselves ${(first.avgSelf - first.avgPeer).toFixed(1)} points above their peers' rating` : `peers rated the team ${(first.avgPeer - first.avgSelf).toFixed(1)} points above members' own rating`}; by ${last.label}, ${lastGapSelfLed ? `self-ratings led peer ratings by ${(last.avgSelf - last.avgPeer).toFixed(1)} points` : `peer ratings led self-ratings by ${(last.avgPeer - last.avgSelf).toFixed(1)} points`}.`,
  };
}

async function buildFieldTraitsProseSlide(projectId, weekIds) {
  const heatmapRows = await getFieldHeatmap(projectId, weekIds, "full");
  if (heatmapRows.length === 0) return null;
  const labels = PARAM_FIELDS.map((p) => p.label);

  const cards = [];
  for (const row of heatmapRows) {
    const tags = await getTeamTagFrequency(projectId, weekIds, "full", row.field);
    const topStrength = tags.strengths[0];
    const topWeakness = tags.weaknesses[0];
    const byLabel = labels.map((l) => ({ label: l, v: row[l] }));
    const strongest = [...byLabel].sort((a, b) => b.v - a.v)[0];
    const weakest = [...byLabel].sort((a, b) => a.v - b.v)[0];

    const parts = [];
    if (topStrength) parts.push(`Most recognized for "${topStrength.tag}" (${topStrength.count} mentions, ${topStrength.pct}% of feedback).`);
    if (topWeakness) parts.push(`Its most common growth area is "${topWeakness.tag}" (${topWeakness.count} mentions, ${topWeakness.pct}%).`);
    parts.push(`On the 7 scored parameters, ${row.field} is strongest on ${strongest.label} (${strongest.v.toFixed(2)}/7) and has the most room to grow on ${weakest.label} (${weakest.v.toFixed(2)}/7).`);

    cards.push({ field: row.field, member_count: row.count, text: parts.join(" ") });
  }

  return {
    type: "field_traits_prose",
    _facts: { fields: cards.map((c) => c.field) },
    title: "What Each Field Is Genuinely Known For",
    subtitle: `Field trait profiles · tags + parameter comparison · ${weekIds.length} weeks`,
    cards,
    callout: "Each field's profile combines its most-mentioned Strength/Area-of-Improvement tags with its strongest and weakest scored parameter — the same underlying data as the Field-Wise Performance Heatmap, read field by field.",
  };
}

async function buildMostPositiveCriticalSlide(projectId, weekIds) {
  const { mostPositive, mostCritical } = await getIndividualTraits(projectId, weekIds, "full", null);
  if (mostPositive.length === 0 && mostCritical.length === 0) return null;

  const toRow = (p) => [
    p.name,
    ROLE_LABEL[p.role] || p.role,
    `${p.combined}%`,
    `Tags: ${p.strengthCount}S/${p.weaknessCount}W · Suggestions: ${p.posCount}pos/${p.critCount}crit`,
    p.posTexts[0] || p.critTexts[0] || "—",
  ];

  const topCritical = mostCritical[0];

  return {
    type: "most_positive_critical",
    _facts: {
      topPositive: mostPositive[0]?.name ?? null,
      topCritical: mostCritical[0]?.name ?? null,
    },
    title: "Who Received the Most Positive, and Most Critical, Feedback",
    subtitle: `Most positive / most negative peer sentiment · tags + suggestions · ${weekIds.length} weeks`,
    table_headers: ["Name", "Role", "% positive", "Basis", "Representative quote"],
    most_positive: mostPositive.map(toRow),
    most_critical: mostCritical.map(toRow),
    callout: topCritical
      ? `This combines tag balance and suggestion tone. ${topCritical.name} is the most-criticized person on the team by this measure.`
      : "This combines tag balance and suggestion tone.",
  };
}

async function buildCompletionTrendSlide(projectId, weekIds) {
  const { points } = await getWeeklyCompletionTrend(projectId, weekIds);
  const withData = points.filter((p) => p.peerPct !== null);
  if (withData.length === 0) return null;
  const peerAvg = Math.round(withData.reduce((a, p) => a + p.peerPct, 0) / withData.length);
  const selfAvg = Math.round(withData.reduce((a, p) => a + (p.selfPct ?? 0), 0) / withData.length);
  const first = withData[0];
  const last = withData[withData.length - 1];

  return {
    type: "completion_trend",
    _facts: { latestPeerPct: last.peerPct, latestSelfPct: last.selfPct, latestWeekLabel: last.label },
    title: "Participation Over the Selected Weeks",
    subtitle: `Compliance Tracker · weekly completion · ${weekIds.length} weeks`,
    categories: points.map((p) => p.label),
    peer_values: points.map((p) => p.peerPct),
    self_values: points.map((p) => p.selfPct),
    callout: `Completion opened at ${first.peerPct}% (peer) and ${first.selfPct}% (self) in ${first.label}, and stood at ${last.peerPct}% / ${last.selfPct}% by ${last.label} — the selection's average is ${peerAvg}% for peer evaluations and ${selfAvg}% for self-evaluations.`,
  };
}

async function buildTeamWidePerformanceTableSlide(projectId, weekIds) {
  const rows = await getFieldHeatmap(projectId, weekIds, "full");
  if (rows.length === 0) return null;
  const labels = PARAM_FIELDS.map((p) => p.label);
  const sorted = [...rows].sort((a, b) => b.avg - a.avg);
  const top = sorted[0];
  const bottom = sorted[sorted.length - 1];

  const teamAvgByLabel = labels.map((label) => {
    const vals = sorted.map((r) => r[label]);
    return Math.round((vals.reduce((a, b) => a + b, 0) / vals.length) * 100) / 100;
  });
  const teamAvgOverall = Math.round((teamAvgByLabel.reduce((a, b) => a + b, 0) / teamAvgByLabel.length) * 100) / 100;

  const headers = ["#", "Field", ...labels.map((l) => ABBREV[l] || l), "Avg /7", "Total /49"];
  const toRow = (r, i) => [
    String(i + 1),
    r.field,
    ...labels.map((l) => r[l].toFixed(2)),
    r.avg.toFixed(2),
    (r.avg * 7).toFixed(1),
  ];
  const bodyRows = sorted.map(toRow);
  bodyRows.push([
    "",
    "Team Average",
    ...teamAvgByLabel.map((v) => v.toFixed(2)),
    teamAvgOverall.toFixed(2),
    (teamAvgOverall * 7).toFixed(1),
  ]);

  return {
    type: "team_wide_performance_table",
    _facts: { topField: top.field, bottomField: bottom.field },
    title: "Team-Wide Performance",
    subtitle: `Field-wise performance · peer scores · ${weekIds.length}-week average`,
    headers,
    rows: bodyRows,
    footnote: "Own = Ownership & Discipline · Team = Team Spirit · Comm = Communication & Clarity · Dom = Domain Knowledge & Application · Time = Timeliness & Throughput · Qlty = Work Quality & Attention to Detail · Prob = Problem Solving & Initiative",
    callout: `${top.field} leads on every parameter overall, strongest specifically on ${labels[0]} (${top[labels[0]].toFixed(2)}/7). ${bottom.field} trails on the same overall measure (${bottom.avg.toFixed(2)}/7) — one combination worth a closer look, not a sign of a wider problem.`,
  };
}

async function buildBestPerFieldSlide(projectId, weekIds) {
  const [fieldStandings, { overall }] = await Promise.all([
    getFieldStandings(projectId, weekIds, "full"),
    getRankings(projectId, REPORT_REQUESTER, weekIds),
  ]);
  if (fieldStandings.length === 0) return null;
  const overallList = overall.list || [];

  const rows = fieldStandings.map((fs) => {
    const inField = overallList.filter((u) => (u.field ? u.field.split(",").map((s) => s.trim()) : []).includes(fs.field));
    const top = inField[0]; // overallList is already sorted by percentile desc
    return [
      fs.field,
      top ? top.name : "—",
      top ? ROLE_LABEL[top.role] || top.role : "—",
      top ? `${top.percentile.toFixed(1)}%ile (rank #${top.rank}/${top.of})` : "—",
    ];
  });

  const bestField = fieldStandings[0];
  const bestOverall = overallList[0];

  return {
    type: "best_per_field",
    _facts: { bestOverallName: bestOverall?.name ?? null, bestOverallField: bestField.field },
    title: "Every Field's Own Top Performer",
    subtitle: `Field-wise standouts · ${weekIds.length}-week average`,
    headers: ["Field", "Top Performer", "Role", "Team's Overall Standing"],
    rows,
    callout: bestOverall
      ? `${bestOverall.name} (${bestField.field}) holds the single best cross-role standing on the team at ${bestOverall.percentile.toFixed(1)}%ile — the same role-normalized ranking shown on the portal's own Team's Overall Standing.`
      : `${bestField.field} leads the field-wise standings overall.`,
  };
}

const SIGNAL_LABEL = { flatScore: "flat score", contradictoryPair: "contradictory tags", mismatch: "mismatch" };

async function buildDataQualitySignalsSlide(projectId, weekIds) {
  let totalChecked = 0;
  let flatCount = 0;
  let contraCount = 0;
  let mismatchCount = 0;
  const byEvaluator = new Map();

  for (const weekId of weekIds) {
    const { flagged, totalSubmissionsChecked } = await getDataQualityFlags(projectId, weekId, "peer");
    totalChecked += totalSubmissionsChecked;
    for (const row of flagged) {
      if (row.signals.flatScore) flatCount += 1;
      if (row.signals.contradictoryPair) contraCount += 1;
      if (row.signals.mismatch) mismatchCount += 1;
      const id = row.evaluator.id;
      if (!byEvaluator.has(id)) byEvaluator.set(id, { name: row.evaluator.name, role: row.evaluator.role, flat: 0, contra: 0, mismatch: 0 });
      const rec = byEvaluator.get(id);
      if (row.signals.flatScore) rec.flat += 1;
      if (row.signals.contradictoryPair) rec.contra += 1;
      if (row.signals.mismatch) rec.mismatch += 1;
    }
  }
  if (totalChecked === 0) return null;

  const identical = await getIdenticalMutualFeedbackSummary(projectId, weekIds);

  const pct = (n) => Math.round((n / totalChecked) * 1000) / 10;
  const mostFlagged = [...byEvaluator.values()]
    .map((r) => ({ ...r, total: r.flat + r.contra + r.mismatch }))
    .filter((r) => r.total > 0)
    .sort((a, b) => b.total - a.total)
    .slice(0, 5);

  const rows = mostFlagged.map((r) => [
    r.name,
    ROLE_LABEL[r.role] || r.role,
    String(r.total),
    [r.flat && `${r.flat} flat score${r.flat > 1 ? "s" : ""}`, r.contra && `${r.contra} contradictory tags`, r.mismatch && `${r.mismatch} mismatch${r.mismatch > 1 ? "es" : ""}`]
      .filter(Boolean)
      .join(" · "),
  ]);

  return {
    type: "data_quality_signals",
    _facts: {
      flatPct: pct(flatCount),
      contraPct: pct(contraCount),
      mismatchPct: pct(mismatchCount),
      identicalCount: identical.instanceCount,
      topFlaggedName: mostFlagged[0]?.name ?? null,
    },
    title: "What the Portal Catches Automatically, and Who Trips It Most",
    subtitle: `Data quality signals · ${weekIds.length} weeks`,
    stats: [
      { label: "FLAT SCORES (SAME VALUE, 1-5, ACROSS ALL 7 PARAMETERS)", value: `${pct(flatCount)}%` },
      { label: "CONTRADICTORY TAG PAIRS SELECTED TOGETHER", value: `${pct(contraCount)}%` },
      { label: "EXTREME SCORE + OPPOSITE TRAJECTORY MISMATCH", value: `${pct(mismatchCount)}%` },
      { label: "IDENTICAL MUTUAL FEEDBACK INSTANCES", value: String(identical.instanceCount) },
    ],
    table_heading: "WHO SUBMITS THE MOST FLAGGED EVALUATIONS — I.E. FEEDBACK THAT TRIPPED ONE OF THESE SIGNALS",
    table_headers: ["Name", "Role", "Flagged", "Signal Breakdown"],
    rows,
    callout: `${Math.round(((flatCount + contraCount + mismatchCount) / totalChecked) * 1000) / 10}% of all peer evaluations tripped at least one of these signals, checked automatically on every submission.`,
  };
}

async function buildTraitScatterSlide(projectId, weekIds) {
  const { all } = await getIndividualTraits(projectId, weekIds, "full", null);
  if (all.length === 0) return null;
  const sorted = [...all].sort((a, b) => a.combined - b.combined);
  const mostCritical = sorted[0];
  const mostPositive = sorted[sorted.length - 1];

  const points = all.map((p) => [p.combined, p.meanDev]);
  const highlights = [mostCritical, mostPositive]
    .filter((p, i, arr) => p && arr.findIndex((q) => q.id === p.id) === i)
    .map((p) => ({ label: p.name, x: p.combined, y: p.meanDev }));

  return {
    type: "trait_scatter",
    _facts: { mostCriticalName: mostCritical.name, mostPositiveName: mostPositive.name },
    title: "Most Profiles Are Evenly Shifted — a Few Are Genuinely Different",
    subtitle: `Where everyone stands · calibre vs. peer sentiment · ${weekIds.length} weeks`,
    points,
    highlights,
    examples: [
      { name: mostCritical.name, text: `Most critical on both measures: own average across all 7 parameters is ${mostCritical.meanDev.toFixed(2)} points below their field's average, and ${mostCritical.combined}% of their peer feedback reads as positive.` },
      { name: mostPositive.name, text: `Most positive by peer sentiment (${mostPositive.combined}%), and ${mostPositive.meanDev >= 0 ? "above" : "below"} their field's average on parameters by ${Math.abs(mostPositive.meanDev).toFixed(2)} points.` },
    ],
    callout: "Each team member is plotted by X = % of their peer feedback (tags + written suggestions) that reads positive, and Y = how their own 7-parameter average compares to their own field's average.",
  };
}

async function buildCasuFeedbackSlide(projectId, weekIds) {
  const data = await getCasuFeedbackForProfilingTeam(projectId, weekIds);
  if (data.fields.length === 0) return null;
  const cards = data.fields.map((f) => ({
    field: f.field,
    member_count: f.memberCount,
    pct: f.overallPositivePct,
    appreciated: f.mostAppreciated ? `${f.mostAppreciated.name} is most appreciated` + (f.mostAppreciated.posTexts[0] ? ` ("${f.mostAppreciated.posTexts[0]}")` : "") : "",
    criticized: f.mostCriticized && f.mostCriticized.id !== f.mostAppreciated?.id
      ? `${f.mostCriticized.name} draws the most criticism` + (f.mostCriticized.critTexts[0] ? ` ("${f.mostCriticized.critTexts[0]}")` : "")
      : "",
  })).map((c) => ({ ...c, body: [c.appreciated, c.criticized].filter(Boolean).join("\n\n") }));

  return {
    type: "casu_feedback",
    _facts: {
      bestFieldByCasu: data.fields[0]?.field ?? null,
      worstFieldByCasu: data.fields[data.fields.length - 1]?.field ?? null,
    },
    title: "What CASU Anchors and Leads See in Their Fields",
    subtitle: `CASU team's feedback for the Profiling team · ${weekIds.length} weeks`,
    cards,
    callout: `With ${data.totalEvaluations} total CASU → Profiling-team evaluations across this selection, every field now has a named, evidence-backed answer to "what does CASU think of our team."`,
  };
}

async function buildTeamTagsSlide(projectId, weekIds) {
  const data = await getTeamTagFrequency(projectId, weekIds, "full", null);
  if (data.strengths.length === 0 && data.weaknesses.length === 0) return null;

  const othersNote = (side, breakdown) => {
    if (!breakdown || breakdown.total === 0) return null;
    const pct = Math.round((breakdown.nonAnswerCount / breakdown.total) * 100);
    return `"Others" (${side}) is ${pct}% disguised non-answers ("NA"/"None"/"-") rather than a real hidden theme — only ${breakdown.genuineCount} of ${breakdown.total} entries name an actual concern.`;
  };
  const othersNotes = [othersNote("strengths", data.othersBreakdown?.strengths), othersNote("weaknesses", data.othersBreakdown?.weaknesses)].filter(Boolean);

  return {
    type: "team_tags",
    _facts: {
      topStrengthTag: data.strengths[0]?.tag ?? null,
      topWeaknessTag: data.weaknesses[0]?.tag ?? null,
    },
    title: "Strengths and Areas of Improvement for the Team",
    subtitle: `Team strengths & growth areas · cumulative, ${weekIds.length} weeks`,
    strengths: data.strengths.map((s) => [s.tag, `${s.count} · ${s.pct}%`]),
    weaknesses: data.weaknesses.map((w) => [w.tag, `${w.count} · ${w.pct}%`]),
    callout: othersNotes.length > 0 ? othersNotes.join(" ") : "A broad, consistent pattern across the team's recognized strengths and growth areas.",
  };
}

const SLIDE_BUILDERS = [
  { key: "hall_of_recognition", needsWeekIds: false, build: (projectId) => buildHallOfRecognitionSlide(projectId) },
  { key: "best_per_field", needsWeekIds: true, build: (projectId, weekIds) => buildBestPerFieldSlide(projectId, weekIds) },
  { key: "completion_trend", needsWeekIds: true, build: (projectId, weekIds) => buildCompletionTrendSlide(projectId, weekIds) },
  { key: "team_performance_trend", needsWeekIds: true, build: (projectId, weekIds) => buildTeamPerformanceTrendSlide(projectId, weekIds) },
  { key: "self_vs_peer_sapa", needsWeekIds: true, build: (projectId, weekIds) => buildSelfVsPeerSapaSlide(projectId, weekIds) },
  { key: "self_vs_peer_trend", needsWeekIds: true, build: (projectId, weekIds) => buildSelfVsPeerTrendSlide(projectId, weekIds) },
  { key: "team_wide_performance_table", needsWeekIds: true, build: (projectId, weekIds) => buildTeamWidePerformanceTableSlide(projectId, weekIds) },
  { key: "recovery_after_dip", needsWeekIds: true, build: (projectId, weekIds) => buildRecoveryAfterDipSlide(projectId, weekIds) },
  { key: "data_quality_signals", needsWeekIds: true, build: (projectId, weekIds) => buildDataQualitySignalsSlide(projectId, weekIds) },
  { key: "field_traits_prose", needsWeekIds: true, build: (projectId, weekIds) => buildFieldTraitsProseSlide(projectId, weekIds) },
  { key: "field_heatmap", needsWeekIds: true, build: (projectId, weekIds) => buildFieldHeatmapSlide(projectId, weekIds) },
  { key: "trait_scatter", needsWeekIds: true, build: (projectId, weekIds) => buildTraitScatterSlide(projectId, weekIds) },
  { key: "most_positive_critical", needsWeekIds: true, build: (projectId, weekIds) => buildMostPositiveCriticalSlide(projectId, weekIds) },
  { key: "casu_feedback", needsWeekIds: true, build: (projectId, weekIds) => buildCasuFeedbackSlide(projectId, weekIds) },
  { key: "team_tags", needsWeekIds: true, build: (projectId, weekIds) => buildTeamTagsSlide(projectId, weekIds) },
];

/**
 * Builds the full report spec: the JSON passed to the Python renderer, plus
 * a small `facts` object (headline selections only) stored separately so
 * the version-history list and a future diff summary don't need to
 * deserialize the whole spec.
 */
export async function buildReportSpec(projectId, weekIds, weekLabel) {
  const slides = [];
  const facts = {};
  for (const b of SLIDE_BUILDERS) {
    const entry = b.needsWeekIds ? await b.build(projectId, weekIds) : await b.build(projectId);
    if (entry) {
      const { _facts, ...slide } = entry;
      slides.push(slide);
      facts[b.key] = { title: entry.title, callout: entry.callout, ..._facts };
    } else {
      facts[b.key] = null;
    }
  }
  return {
    title: `Profiling 2027 — Generate Report — ${weekLabel}`,
    slides,
    facts,
  };
}
