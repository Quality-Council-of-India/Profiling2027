// Diff summary between two Generate Report versions.
//
// Compares the small `facts` snapshots each version already stores (see
// reportNarrative.js's `_facts` on every slide builder) using the same
// fill-in-the-blank-template philosophy as the rest of this feature: a
// fixed comparator per slide type, filled in only when the underlying
// numbers actually differ — never free text, never a guess at why
// something changed.

const SLIDE_LABELS = {
  hall_of_recognition: "Hall of Recognition",
  best_per_field: "Every Field's Own Top Performer",
  completion_trend: "Weekly Completion Trend",
  team_performance_trend: "Team Performance Trend",
  self_vs_peer_sapa: "Self vs. Peer / SAPA Calibration",
  self_vs_peer_trend: "Self vs. Peer Weekly Trend",
  team_wide_performance_table: "Team-Wide Performance",
  recovery_after_dip: "Recovery After a Dip",
  data_quality_signals: "Data Quality Signals",
  field_traits_prose: "Field Traits",
  field_heatmap: "Field-Wise Performance Heatmap",
  trait_scatter: "Trait Scatter",
  most_positive_critical: "Most Positive & Most Critical Feedback",
  casu_feedback: "CASU Feedback for the Profiling Team",
  team_tags: "Strengths and Areas of Improvement",
};

function namesChanged(oldArr, newArr) {
  const a = (oldArr || []).slice().sort().join(" & ");
  const b = (newArr || []).slice().sort().join(" & ");
  return a !== b;
}

const COMPARATORS = {
  hall_of_recognition(o, n) {
    const lines = [];
    const pairs = [
      ["Top Profiler", "topProfiler"],
      ["Top Group Anchor", "topGroupAnchor"],
      ["Top CASU Anchor", "topCasuAnchor"],
      ["Overall Star Performer", "overallStar"],
    ];
    for (const [label, key] of pairs) {
      if (namesChanged(o[key], n[key])) {
        lines.push(`${label} changed: ${(o[key] || []).join(" & ") || "—"} → ${(n[key] || []).join(" & ") || "—"}`);
      }
    }
    return lines;
  },
  best_per_field(o, n) {
    if (o.bestOverallName !== n.bestOverallName) {
      return [`Best overall performer changed: ${o.bestOverallName || "—"} (${o.bestOverallField || "—"}) → ${n.bestOverallName || "—"} (${n.bestOverallField || "—"})`];
    }
    return [];
  },
  completion_trend(o, n) {
    if (o.latestPeerPct !== n.latestPeerPct || o.latestSelfPct !== n.latestSelfPct) {
      return [`Latest week completion changed: ${o.latestPeerPct}% peer / ${o.latestSelfPct}% self (${o.latestWeekLabel}) → ${n.latestPeerPct}% peer / ${n.latestSelfPct}% self (${n.latestWeekLabel})`];
    }
    return [];
  },
  team_performance_trend(o, n) {
    if (o.direction !== n.direction) {
      return [`Trend direction changed: ${o.direction} → ${n.direction} (period averages now ${(n.periodAverages || []).join(" → ")})`];
    }
    return [];
  },
  self_vs_peer_sapa(o, n) {
    if (o.profilerAligned !== n.profilerAligned || o.profilerOver !== n.profilerOver || o.profilerUnder !== n.profilerUnder) {
      return [`Profiler SAPA split changed: ${o.profilerAligned}% aligned / ${o.profilerOver}% over / ${o.profilerUnder}% under → ${n.profilerAligned}% aligned / ${n.profilerOver}% over / ${n.profilerUnder}% under`];
    }
    return [];
  },
  self_vs_peer_trend(o, n) {
    if (o.lastLeader !== n.lastLeader) {
      return [`Self vs. peer rating lead switched from ${o.lastLeader} to ${n.lastLeader}`];
    }
    return [];
  },
  team_wide_performance_table(o, n) {
    const lines = [];
    if (o.topField !== n.topField) lines.push(`Top-performing field changed: ${o.topField || "—"} → ${n.topField || "—"}`);
    if (o.bottomField !== n.bottomField) lines.push(`Lowest-performing field changed: ${o.bottomField || "—"} → ${n.bottomField || "—"}`);
    return lines;
  },
  recovery_after_dip(o, n) {
    if (o.recoveryPct !== n.recoveryPct) {
      return [`Recovery rate changed: ${o.recoveryPct}% → ${n.recoveryPct}% (of ${o.dipCount} → ${n.dipCount} dips)`];
    }
    return [];
  },
  data_quality_signals(o, n) {
    const lines = [];
    if (o.flatPct !== n.flatPct) lines.push(`Flat-score rate changed: ${o.flatPct}% → ${n.flatPct}%`);
    if (o.contraPct !== n.contraPct) lines.push(`Contradictory-tag rate changed: ${o.contraPct}% → ${n.contraPct}%`);
    if (o.mismatchPct !== n.mismatchPct) lines.push(`Mismatch rate changed: ${o.mismatchPct}% → ${n.mismatchPct}%`);
    if (o.identicalCount !== n.identicalCount) lines.push(`Identical mutual feedback instances changed: ${o.identicalCount} → ${n.identicalCount}`);
    if (o.topFlaggedName !== n.topFlaggedName) lines.push(`Most-flagged submitter changed: ${o.topFlaggedName || "—"} → ${n.topFlaggedName || "—"}`);
    return lines;
  },
  field_traits_prose(o, n) {
    const added = (n.fields || []).filter((f) => !(o.fields || []).includes(f));
    const removed = (o.fields || []).filter((f) => !(n.fields || []).includes(f));
    const lines = [];
    if (added.length) lines.push(`New field(s) with a trait profile: ${added.join(", ")}`);
    if (removed.length) lines.push(`Field(s) no longer profiled: ${removed.join(", ")}`);
    return lines;
  },
  field_heatmap(o, n) {
    const lines = [];
    if (o.topField !== n.topField || o.topParam !== n.topParam) {
      lines.push(`Single highest cell changed: ${o.topField || "—"} on ${o.topParam || "—"} → ${n.topField || "—"} on ${n.topParam || "—"}`);
    }
    if (o.bottomField !== n.bottomField) lines.push(`Lowest-average field changed: ${o.bottomField || "—"} → ${n.bottomField || "—"}`);
    return lines;
  },
  trait_scatter(o, n) {
    const lines = [];
    if (o.mostCriticalName !== n.mostCriticalName) lines.push(`Most critical profile changed: ${o.mostCriticalName || "—"} → ${n.mostCriticalName || "—"}`);
    if (o.mostPositiveName !== n.mostPositiveName) lines.push(`Most positive profile changed: ${o.mostPositiveName || "—"} → ${n.mostPositiveName || "—"}`);
    return lines;
  },
  most_positive_critical(o, n) {
    const lines = [];
    if (o.topPositive !== n.topPositive) lines.push(`Most positive feedback recipient changed: ${o.topPositive || "—"} → ${n.topPositive || "—"}`);
    if (o.topCritical !== n.topCritical) lines.push(`Most critical feedback recipient changed: ${o.topCritical || "—"} → ${n.topCritical || "—"}`);
    return lines;
  },
  casu_feedback(o, n) {
    const lines = [];
    if (o.bestFieldByCasu !== n.bestFieldByCasu) lines.push(`Field CASU rates most positively changed: ${o.bestFieldByCasu || "—"} → ${n.bestFieldByCasu || "—"}`);
    if (o.worstFieldByCasu !== n.worstFieldByCasu) lines.push(`Field CASU rates most critically changed: ${o.worstFieldByCasu || "—"} → ${n.worstFieldByCasu || "—"}`);
    return lines;
  },
  team_tags(o, n) {
    const lines = [];
    if (o.topStrengthTag !== n.topStrengthTag) lines.push(`Top strength tag changed: "${o.topStrengthTag || "—"}" → "${n.topStrengthTag || "—"}"`);
    if (o.topWeaknessTag !== n.topWeaknessTag) lines.push(`Top area-of-improvement tag changed: "${o.topWeaknessTag || "—"}" → "${n.topWeaknessTag || "—"}"`);
    return lines;
  },
};

/**
 * Compares two reports' `facts` snapshots, returning one entry per slide
 * type that changed (or newly appeared/disappeared), each with a list of
 * plain-English change lines. A slide type with no changes is omitted
 * entirely — this is a summary of what's different, not a full re-listing
 * of everything.
 */
export function diffReportFacts(oldFacts, newFacts) {
  const results = [];
  const keys = Object.keys(COMPARATORS);
  for (const key of keys) {
    const o = oldFacts?.[key];
    const n = newFacts?.[key];
    const label = SLIDE_LABELS[key] || key;
    if (!o && !n) continue;
    if (!o && n) {
      results.push({ slideKey: key, slideLabel: label, changes: ["This slide is new in this version — not available in the version being compared against."] });
      continue;
    }
    if (o && !n) {
      results.push({ slideKey: key, slideLabel: label, changes: ["This slide is no longer available in this version (not enough data in the current selection)."] });
      continue;
    }
    const changes = COMPARATORS[key](o, n);
    if (changes.length > 0) {
      results.push({ slideKey: key, slideLabel: label, changes });
    }
  }
  return results;
}
