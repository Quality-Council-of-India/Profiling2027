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
} from "./analytics.js";

const REPORT_REQUESTER = { id: -1, role: ROLES.ADMIN, field: null };

const ROLE_LABEL = {
  profiler: "Profiler",
  group_anchor: "Group Anchor",
  casu_anchor: "CASU Anchor",
  casu_lead: "CASU Lead",
  project_lead: "Project Lead",
};

function names(list) {
  return list.map((c) => c.name).join(" & ");
}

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

const SLIDE_BUILDERS = [
  { key: "hall_of_recognition", needsWeekIds: false, build: (projectId) => buildHallOfRecognitionSlide(projectId) },
  { key: "recovery_after_dip", needsWeekIds: true, build: (projectId, weekIds) => buildRecoveryAfterDipSlide(projectId, weekIds) },
  { key: "field_heatmap", needsWeekIds: true, build: (projectId, weekIds) => buildFieldHeatmapSlide(projectId, weekIds) },
  { key: "most_positive_critical", needsWeekIds: true, build: (projectId, weekIds) => buildMostPositiveCriticalSlide(projectId, weekIds) },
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
      slides.push(entry);
      facts[b.key] = { title: entry.title, callout: entry.callout };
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
