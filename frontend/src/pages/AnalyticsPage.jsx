import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toPng } from "html-to-image";
import { BarChart, Bar, LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer } from "recharts";
import { useAuth } from "../context/AuthContext.jsx";
import { weeksApi, scoresApi, analyticsApi, adminApi } from "../api/endpoints.js";
import { Card, StatCard, Spinner, ErrorBanner, EmptyState, RefreshButton, ToggleSwitch, Modal } from "../components/ui.jsx";
import WeekSelector from "../components/WeekSelector.jsx";
import RankingCard from "../components/RankingCard.jsx";
import FieldStandingCard from "../components/FieldStandingCard.jsx";
import PeerScoreTrendChart from "../components/charts/PeerScoreTrendChart.jsx";
import HeatmapGrid from "../components/charts/HeatmapGrid.jsx";
import QuadrantPlot from "../components/charts/QuadrantPlot.jsx";
import SAPAGauge from "../components/charts/SAPAGauge.jsx";
import { PARAM_FIELDS, PARAM_LABELS, ACCENT, NAV, ROLE_LABELS, TRAJECTORY_LABELS, AGGREGATE_ROLES } from "../utils/constants.js";

// Categorical palette for the trend line charts (7 parameters / top-5 tags) —
// distinct enough to tell apart, starting with the app's own NAV/ACCENT so
// the first couple of lines feel consistent with the rest of the portal.
const TREND_COLORS = ["#1F3864", "#E07B00", "#22C55E", "#8B5CF6", "#EC4899", "#0EA5E9", "#78716C"];

// Every card's data-export-card key + its on-screen title, for the "Go to
// card" jump dropdown — same keys showCard() already gates on, in the same
// top-to-bottom order the cards actually render in.
const CARD_NAV_ITEMS = [
  { key: "heatmap", label: "Field-Wise Performance Heatmap (Peer Scores)" },
  { key: "sapa", label: "SAPA Distribution by Role" },
  { key: "quadrant", label: "Quadrant Analysis — Performance vs Sentiment" },
  { key: "parameterAlignment", label: "Per-Parameter Alignment — Self vs Peer" },
  { key: "teamTags", label: "Team Strengths & Growth Areas" },
  { key: "teamFocus", label: "What the Team Should Focus On" },
  { key: "teamMomentum", label: "Team Momentum" },
  { key: "recoveryAfterDip", label: "Recovery After a Dip" },
  { key: "individualTraits", label: "Most Positive & Most Critical Feedback" },
  { key: "casuFeedback", label: "CASU Feedback for the Profiling Team" },
  { key: "completionTrend", label: "Weekly Completion % Trend" },
  { key: "identicalMutualFeedback", label: "Identical Mutual Feedback" },
];

function shortTagLabel(tag, max = 28) {
  return tag.length > max ? `${tag.slice(0, max - 1)}…` : tag;
}

function tagLabel(tag, otherText) {
  return tag === "Others" && otherText ? `Others (${otherText})` : tag;
}

// A rounded 0% for a non-empty group reads as "nothing here," which is
// misleading when it actually has a couple of entries — show "<1%" instead.
function formatPct(pct, count) {
  return pct === 0 && count > 0 ? "<1%" : `${pct}%`;
}

// Short forms for the x-axis ticks of the Per-Parameter Breakdown bar chart —
// the full labels (e.g. "Work Quality & Attention to Detail") get clipped.
const SHORT_PARAM_LABELS = {
  ownership_discipline: "Ownership",
  team_spirit: "Team Spirit",
  communication_clarity: "Communication",
  domain_knowledge: "Domain Knowledge",
  timeliness_throughput: "Timeliness",
  work_quality: "Work Quality",
  problem_solving_initiative: "Problem Solving",
};

function averageRows(rows) {
  if (!rows.length) return null;
  const selfKeys = [...PARAM_FIELDS.flatMap((p) => [`${p.key}_self`]), "total_self"];
  const peerKeys = [...PARAM_FIELDS.flatMap((p) => [`${p.key}_peer`]), "total_peer"];
  const avg = {};
  for (const k of selfKeys) avg[k] = rows.reduce((a, r) => a + Number(r[k]), 0) / rows.length;

  // A still-open, not-yet-self-locked week's peer fields come back as null
  // (see scores.controller.js's peerDataLocked) — averaging those in as 0
  // would silently crash the "peer" side of this summary toward zero. Drop
  // locked rows from the peer-side average entirely; if EVERY selected week
  // is locked, there's nothing real to average, so the summary is locked too.
  const unlockedRows = rows.filter((r) => !r.peerDataLocked);
  const peerDataLocked = unlockedRows.length === 0;
  const peerSource = unlockedRows.length ? unlockedRows : rows;
  for (const k of peerKeys) avg[k] = peerSource.reduce((a, r) => a + Number(r[k] ?? 0), 0) / peerSource.length;

  const peer_count = rows.reduce((a, r) => a + r.peer_count, 0);
  const expected_peer_count = rows.reduce((a, r) => a + r.expected_peer_count, 0);
  const sapa_factor = !peerDataLocked && avg.total_self > 0 && avg.total_peer > 0 ? avg.total_self / avg.total_peer : null;
  return { ...avg, peer_count, expected_peer_count, sapa_factor, peerDataLocked };
}

export default function AnalyticsPage() {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const isAggregate = AGGREGATE_ROLES.includes(user.role);

  const weeksQuery = useQuery({ queryKey: ["weeks"], queryFn: weeksApi.list });
  const weeks = weeksQuery.data || [];

  const [selectedWeekIds, setSelectedWeekIds] = useState([]);
  const isMulti = selectedWeekIds.length > 1;

  // Narrows 5 of the Team-Wide Analytics cards (SAPA Distribution, Quadrant,
  // Per-Parameter Alignment, Team Strengths & Growth Areas, Focus
  // Suggestions) to one field at a time — "" means every field. The Heatmap
  // and Team Momentum cards are unaffected: they already show every field
  // (Heatmap) or don't break down by field at all (Team Momentum).
  const [analyticsField, setAnalyticsField] = useState("");
  const [expandedTagList, setExpandedTagList] = useState(null); // "strengths" | "weaknesses" | null
  const [expandedTrendChart, setExpandedTrendChart] = useState(null); // "strengths" | "weaknesses" | null
  const [quadrantExpanded, setQuadrantExpanded] = useState(false);
  useEffect(() => {
    if (weeks.length && selectedWeekIds.length === 0) {
      // Prefer the currently open week — falling back to the most recently
      // closed one otherwise. Just taking the highest week_number (the old
      // logic) picks the wrong week whenever an OLDER week has been
      // reopened for corrections while a NEWER one is still closed.
      const current = weeks.find((w) => w.status === "open") || [...weeks].reverse().find((w) => w.status === "closed");
      if (current) setSelectedWeekIds([current.id]);
    }
  }, [weeks, selectedWeekIds]);

  const trendQuery = useQuery({
    queryKey: ["trend", user.id],
    queryFn: () => scoresApi.trend(user.id),
  });
  const allRows = trendQuery.data?.trend || [];

  const peerTrendQuery = useQuery({
    queryKey: ["peerTrend", user.id],
    queryFn: () => analyticsApi.peerTrend(user.id),
  });
  const peerTrendRows = peerTrendQuery.data?.trend || [];

  const selfEvalHistoryQuery = useQuery({
    queryKey: ["selfEvalHistory", user.id],
    queryFn: () => scoresApi.selfEvalHistory(user.id),
  });
  const selfEvalHistory = selfEvalHistoryQuery.data || [];
  const selectedWeekNums = weeks.filter((w) => selectedWeekIds.includes(w.id)).map((w) => w.week_number);
  const selectedRows = allRows.filter((r) => selectedWeekNums.includes(r.week_number));
  const summary = averageRows(selectedRows);

  const rankingsQuery = useQuery({
    queryKey: ["rankings", selectedWeekIds],
    queryFn: () => analyticsApi.rankings(selectedWeekIds),
    enabled: selectedWeekIds.length > 0,
  });

  // Admin/CASU Lead/Project Lead don't belong to a single field, so "Standing
  // in your field" is meaningless for them — show a field-vs-field
  // leaderboard instead.
  const fieldStandingsQuery = useQuery({
    queryKey: ["fieldStandings", selectedWeekIds],
    queryFn: () => analyticsApi.fieldStandings(selectedWeekIds),
    enabled: selectedWeekIds.length > 0 && !user.field,
  });

  // Every Team-Wide Analytics card now honors the full week selection: one
  // week shows that week's numbers, several (including "Cumulative") pool
  // into an all-time combined view — same rule Standings already followed.
  const heatmapQuery = useQuery({
    queryKey: ["heatmap", selectedWeekIds],
    queryFn: () => analyticsApi.heatmap(selectedWeekIds),
    enabled: isAggregate && selectedWeekIds.length > 0,
  });
  const sapaQuery = useQuery({
    queryKey: ["sapa", selectedWeekIds, analyticsField],
    queryFn: () => analyticsApi.sapa(selectedWeekIds, analyticsField),
    enabled: isAggregate && selectedWeekIds.length > 0,
  });
  const quadrantQuery = useQuery({
    queryKey: ["quadrant", selectedWeekIds, analyticsField],
    queryFn: () => analyticsApi.quadrant(selectedWeekIds, analyticsField),
    enabled: isAggregate && selectedWeekIds.length > 0,
  });
  const parameterAlignmentQuery = useQuery({
    queryKey: ["parameterAlignment", selectedWeekIds, analyticsField],
    queryFn: () => analyticsApi.parameterAlignment(selectedWeekIds, analyticsField),
    enabled: isAggregate && selectedWeekIds.length > 0,
  });
  const parameterAlignmentTrendQuery = useQuery({
    queryKey: ["parameterAlignmentTrend", selectedWeekIds, analyticsField],
    queryFn: () => analyticsApi.parameterAlignmentTrend(selectedWeekIds, analyticsField),
    enabled: isAggregate && isMulti,
  });
  const teamTagsQuery = useQuery({
    queryKey: ["teamTags", selectedWeekIds, analyticsField],
    queryFn: () => analyticsApi.teamTags(selectedWeekIds, analyticsField),
    enabled: isAggregate && selectedWeekIds.length > 0,
  });
  const teamTagTrendQuery = useQuery({
    queryKey: ["teamTagTrend", selectedWeekIds, analyticsField],
    queryFn: () => analyticsApi.teamTagTrend(selectedWeekIds, analyticsField),
    enabled: isAggregate && isMulti,
  });
  const teamFocusSuggestionsQuery = useQuery({
    queryKey: ["teamFocusSuggestions", selectedWeekIds, analyticsField],
    queryFn: () => analyticsApi.teamFocusSuggestions(selectedWeekIds, analyticsField),
    enabled: isAggregate && selectedWeekIds.length > 0,
  });
  const teamTrajectoryQuery = useQuery({
    queryKey: ["teamTrajectory", selectedWeekIds],
    queryFn: () => analyticsApi.teamTrajectory(selectedWeekIds),
    enabled: isAggregate && selectedWeekIds.length > 0,
  });
  const recoveryAfterDipQuery = useQuery({
    queryKey: ["recoveryAfterDip", selectedWeekIds],
    queryFn: () => analyticsApi.recoveryAfterDip(selectedWeekIds),
    enabled: isAggregate && isMulti,
  });
  const identicalMutualFeedbackQuery = useQuery({
    queryKey: ["identicalMutualFeedback", selectedWeekIds],
    queryFn: () => analyticsApi.identicalMutualFeedback(selectedWeekIds),
    enabled: isAggregate && selectedWeekIds.length > 0,
  });
  const individualTraitsQuery = useQuery({
    queryKey: ["individualTraits", selectedWeekIds, analyticsField],
    queryFn: () => analyticsApi.individualTraits(selectedWeekIds, analyticsField),
    enabled: isAggregate && selectedWeekIds.length > 0,
  });
  const casuFeedbackQuery = useQuery({
    queryKey: ["casuFeedback", selectedWeekIds],
    queryFn: () => analyticsApi.casuFeedback(selectedWeekIds),
    enabled: isAggregate && selectedWeekIds.length > 0,
  });
  const completionTrendQuery = useQuery({
    queryKey: ["completionTrend", selectedWeekIds],
    queryFn: () => analyticsApi.completionTrend(selectedWeekIds),
    enabled: isAggregate && isMulti,
  });

  // Master-Admin-only visibility switches for the 7 Team-Wide Analytics
  // cards below, shared project-wide — everyone else (other Admins,
  // Project Leads, CASU Leads) just sees whichever cards are currently on.
  // Defaulting a not-yet-loaded/unknown key to "on" matches the backend's
  // own default and avoids a flash of missing cards while this loads.
  const isMasterAdmin = !!user.is_master_admin;
  // Image export is available to any Admin (incl. the Master Admin — every
  // Master Admin account also has role "admin"), unlike the visibility
  // toggle above which is Master-Admin-only.
  const isAdminRole = user.role === "admin";
  const exportCardAsImage = async (cardKey, filename) => {
    const node = document.querySelector(`[data-export-card="${cardKey}"]`);
    if (!node) return;
    try {
      const dataUrl = await toPng(node, {
        backgroundColor: "#ffffff",
        pixelRatio: 2,
        filter: (el) => el?.getAttribute?.("data-export-exclude") !== "true",
      });
      const link = document.createElement("a");
      link.download = `${filename}.png`;
      link.href = dataUrl;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
    } catch (err) {
      console.error("Failed to export card as image", err);
    }
  };
  const cardSettingsQuery = useQuery({
    queryKey: ["analyticsCardSettings"],
    queryFn: analyticsApi.cardSettings,
    enabled: isAggregate,
  });
  const cardSettings = cardSettingsQuery.data || {};
  const cardSettingsMutation = useMutation({
    mutationFn: (patch) => adminApi.setAnalyticsCardSettings(patch),
    onSuccess: (settings) => queryClient.setQueryData(["analyticsCardSettings"], settings),
  });
  const toggleCard = (key, current) => cardSettingsMutation.mutate({ [key]: !current });
  const showCard = (key) => isMasterAdmin || cardSettings[key] !== false;

  if (weeksQuery.isLoading) return <Spinner />;
  if (weeksQuery.isError) return <ErrorBanner message="Failed to load weeks" />;
  if (weeks.length === 0) {
    return <EmptyState title="No weeks yet" message="Ask an Admin to add the first week from the Admin Panel." />;
  }
  if (selectedWeekIds.length === 0) return <Spinner />;

  const rangeLabel = isMulti
    ? `${selectedWeekIds.length}-week average`
    : weeks.find((w) => w.id === selectedWeekIds[0])?.label || "";

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div className="flex items-center gap-2">
          <div>
            <h1 className="text-xl font-bold text-slate-900">Analytics</h1>
            <p className="text-sm text-slate-500">Pick any week(s) to explore — including a cumulative view across the whole cycle</p>
          </div>
          <RefreshButton
            onClick={() => {
              queryClient.invalidateQueries({ queryKey: ["trend"] });
              queryClient.invalidateQueries({ queryKey: ["peerTrend"] });
              queryClient.invalidateQueries({ queryKey: ["rankings"] });
              queryClient.invalidateQueries({ queryKey: ["fieldStandings"] });
              queryClient.invalidateQueries({ queryKey: ["heatmap"] });
              queryClient.invalidateQueries({ queryKey: ["sapa"] });
              queryClient.invalidateQueries({ queryKey: ["quadrant"] });
              queryClient.invalidateQueries({ queryKey: ["parameterAlignment"] });
              queryClient.invalidateQueries({ queryKey: ["parameterAlignmentTrend"] });
              queryClient.invalidateQueries({ queryKey: ["teamTags"] });
              queryClient.invalidateQueries({ queryKey: ["teamTagTrend"] });
              queryClient.invalidateQueries({ queryKey: ["teamFocusSuggestions"] });
              queryClient.invalidateQueries({ queryKey: ["teamTrajectory"] });
            }}
            isFetching={trendQuery.isFetching || rankingsQuery.isFetching}
            label="Refresh Analytics"
          />
        </div>
      </div>

      <Card className="p-4">
        <WeekSelector weeks={weeks} selectedIds={selectedWeekIds} onChange={setSelectedWeekIds} />
      </Card>

      {/* ── Personal score summary for the selected range ──
          Admin never submits or receives evaluations, so there's no personal
          score to show them here — this whole section is scoped to roles
          that actually get scored (everyone else, including Project Lead
          and CASU Lead, who ARE evaluated). */}
      {user.role !== "admin" && (
        <>
          {trendQuery.isLoading ? (
            <Spinner />
          ) : !summary ? (
            <Card className="p-6 text-center text-sm text-slate-400">
              No scored data for this selection yet — check back once evaluations start coming in for {rangeLabel}.
            </Card>
          ) : (
            <>
              {summary.peerDataLocked && (
                <Card className="p-4 border-amber-200 bg-amber-50/60">
                  <p className="text-sm text-slate-700">
                    🔒 <strong>Submit your Self-Evaluation</strong> for {rangeLabel} to unlock this range's peer
                    comparison. This keeps your self-rating honest, uninfluenced by what peers have already said
                    about you this week.
                  </p>
                </Card>
              )}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <StatCard label="Total Self" value={summary.total_self.toFixed(1)} sub={`${rangeLabel} · /49`} tone="accent" />
                <StatCard
                  label="Total Peer"
                  value={summary.peerDataLocked ? "🔒" : summary.total_peer.toFixed(1)}
                  sub={
                    summary.peerDataLocked
                      ? "Submit your Self-Eval to unlock"
                      : `${summary.peer_count} of ${summary.expected_peer_count} peer responses`
                  }
                  tone="info"
                />
                <Card className="p-4 flex flex-col">
                  <h2 className="text-sm font-semibold text-slate-800 mb-2">SAPA Factor</h2>
                  <div className="flex-1 flex flex-col justify-center">
                    {summary.peerDataLocked ? (
                      <p className="text-sm text-slate-400">Submit your Self-Evaluation to calculate this.</p>
                    ) : (
                      <SAPAGauge sapa={summary.sapa_factor} />
                    )}
                  </div>
                </Card>
              </div>

              <Card interactive className="p-5">
                <h2 className="text-sm font-semibold text-slate-800 mb-1">Total Peer Score — Week on Week</h2>
                <p className="text-xs text-slate-500 mb-3">
                  Your Total Peer Score each week, against your sub-field's average and the overall team's average for
                  that same week.
                </p>
                {peerTrendQuery.isLoading ? (
                  <Spinner />
                ) : peerTrendQuery.isError ? (
                  <ErrorBanner message="Failed to load weekly trend" />
                ) : peerTrendRows.length === 0 ? (
                  <p className="text-sm text-slate-400 text-center py-8">No weeks have opened yet.</p>
                ) : (
                  <PeerScoreTrendChart trend={peerTrendRows} />
                )}
              </Card>

              <Card interactive className="p-5">
                <h2 className="text-sm font-semibold text-slate-800 mb-3">Per-Parameter Breakdown — {rangeLabel}</h2>
                {summary.peerDataLocked ? (
                  <p className="text-sm text-slate-400 text-center py-10">
                    Submit your Self-Evaluation for {rangeLabel} to unlock this.
                  </p>
                ) : (
                  <ResponsiveContainer width="100%" height={280}>
                    <BarChart data={PARAM_FIELDS.map(({ key }) => ({
                      param: SHORT_PARAM_LABELS[key] ?? key,
                      Self: summary[`${key}_self`],
                      Peer: summary[`${key}_peer`],
                    }))}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#f0f0f0" />
                      <XAxis dataKey="param" tick={{ fontSize: 10.5 }} interval={0} angle={-20} textAnchor="end" height={55} />
                      <YAxis domain={[0, 7]} tick={{ fontSize: 11 }} />
                      <Tooltip contentStyle={{ fontSize: 12 }} formatter={(v) => Number(v).toFixed(1)} />
                      <Legend iconSize={8} wrapperStyle={{ fontSize: 11 }} />
                      <Bar dataKey="Self" fill={ACCENT} radius={[3, 3, 0, 0]} />
                      <Bar dataKey="Peer" fill={NAV} radius={[3, 3, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                )}
              </Card>

              <Card interactive className="p-5">
                <h2 className="text-sm font-semibold text-slate-800 mb-1">My Self-Evaluation History</h2>
                <p className="text-xs text-slate-500 mb-3">
                  What you said about yourself — trajectory, strengths, areas of improvement, and your improvement
                  plan — for every week you've submitted a Self-Evaluation.
                </p>
                {selfEvalHistoryQuery.isLoading ? (
                  <Spinner />
                ) : selfEvalHistoryQuery.isError ? (
                  <ErrorBanner message="Failed to load Self-Evaluation history" />
                ) : selfEvalHistory.length === 0 ? (
                  <p className="text-sm text-slate-400 text-center py-8">No Self-Evaluations submitted yet.</p>
                ) : (
                  <div className="overflow-x-auto -mx-1">
                    <table className="w-full text-xs">
                      <thead>
                        <tr className="border-b border-slate-200">
                          <th className="text-left px-2 py-1.5 font-medium text-slate-500 uppercase whitespace-nowrap">Week</th>
                          <th className="text-left px-2 py-1.5 font-medium text-slate-500 uppercase whitespace-nowrap">Trajectory</th>
                          <th className="text-left px-2 py-1.5 font-medium text-slate-500 uppercase">Strengths</th>
                          <th className="text-left px-2 py-1.5 font-medium text-slate-500 uppercase">Areas of Improvement</th>
                          <th className="text-left px-2 py-1.5 font-medium text-slate-500 uppercase">Improvement Plan</th>
                        </tr>
                      </thead>
                      <tbody>
                        {selfEvalHistory.map((h) => (
                          <tr key={h.week.id} className="border-b border-slate-50 align-top">
                            <td className="px-2 py-2 font-medium text-slate-700 whitespace-nowrap">{h.week.label}</td>
                            <td className="px-2 py-2 whitespace-nowrap text-slate-600">{TRAJECTORY_LABELS[h.trajectory] || "—"}</td>
                            <td className="px-2 py-2">
                              <div className="flex flex-wrap gap-1">
                                {(h.strengths_tags || []).map((tag) => (
                                  <span key={tag} className="text-[10px] px-1.5 py-0.5 rounded-full bg-green-100 text-green-800">
                                    {tagLabel(tag, h.strengths_other_text)}
                                  </span>
                                ))}
                              </div>
                            </td>
                            <td className="px-2 py-2">
                              <div className="flex flex-wrap gap-1">
                                {(h.weakness_tags || []).map((tag) => (
                                  <span key={tag} className="text-[10px] px-1.5 py-0.5 rounded-full bg-red-100 text-red-800">
                                    {tagLabel(tag, h.weakness_other_text)}
                                  </span>
                                ))}
                              </div>
                            </td>
                            <td className="px-2 py-2 text-slate-600 max-w-xs">{h.improvement_suggestion}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </Card>
            </>
          )}
        </>
      )}

      {/* ── Standings ── */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-start">
        {rankingsQuery.isLoading ? (
          <Card className="p-6 lg:col-span-2 flex items-center justify-center">
            <Spinner />
          </Card>
        ) : rankingsQuery.isError ? (
          <Card className="p-6 lg:col-span-2">
            <ErrorBanner message="Failed to load rankings" />
          </Card>
        ) : (
          <>
            {user.field ? (
              <RankingCard
                title={`Standing in ${rankingsQuery.data.field?.fieldLabel ?? user.field} — ${rangeLabel}`}
                myRank={rankingsQuery.data.field?.myRank}
                total={rankingsQuery.data.field?.totalInField}
                list={rankingsQuery.data.field?.list}
                meId={user.id}
                emptyLabel="Not enough data yet for this range."
              />
            ) : fieldStandingsQuery.isLoading ? (
              <Spinner />
            ) : fieldStandingsQuery.isError ? (
              <ErrorBanner message="Failed to load field standings" />
            ) : (
              <FieldStandingCard
                title={`Field-Wise Standing — ${rangeLabel}`}
                standings={fieldStandingsQuery.data?.standings}
                weekIds={selectedWeekIds}
              />
            )}
            <RankingCard
              title={`Team's Overall Standing — ${rangeLabel}`}
              myRank={rankingsQuery.data.overall?.myRank}
              total={rankingsQuery.data.overall?.totalOverall}
              list={rankingsQuery.data.overall?.list}
              meId={user.id}
              rankBasis="percentile"
            />
          </>
        )}
      </div>

      {/* ── Leads/Admin: full aggregate views, honoring the full week selection ── */}
      {isAggregate && (
        <>
          <div>
            <h2 className="text-base font-semibold text-slate-800 mt-2">Team-Wide Analytics — {rangeLabel}</h2>
            <p className="text-xs text-slate-500">
              Every card below reflects your full week selection above — pick one week for that week's numbers, or
              several (including "Cumulative") for an all-time combined view. Per-Parameter Alignment and Team
              Strengths & Growth Areas additionally show a trend line across the selected weeks once you pick more
              than one.
            </p>
            <div className="flex items-center gap-2 mt-3">
              <label htmlFor="analytics-field-filter" className="text-xs font-medium text-slate-600">
                Field filter:
              </label>
              <select
                id="analytics-field-filter"
                value={analyticsField}
                onChange={(e) => setAnalyticsField(e.target.value)}
                className="px-3 py-1.5 border border-slate-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-accent/30 focus:border-accent transition-standard"
              >
                <option value="">All Fields</option>
                {(fieldStandingsQuery.data?.standings || []).map((s) => (
                  <option key={s.field} value={s.field}>{s.field}</option>
                ))}
              </select>
              <InfoTooltip text="Narrows SAPA Distribution, Quadrant, Per-Parameter Alignment, Team Strengths, and Focus Suggestions to one field." />
            </div>
            <div className="flex items-center gap-2 mt-2">
              <label htmlFor="analytics-go-to-card" className="text-xs font-medium text-slate-600">
                Go to card:
              </label>
              <select
                id="analytics-go-to-card"
                value=""
                onChange={(e) => {
                  if (!e.target.value) return;
                  document.querySelector(`[data-export-card="${e.target.value}"]`)?.scrollIntoView({ behavior: "smooth", block: "start" });
                  e.target.value = "";
                }}
                className="px-3 py-1.5 border border-slate-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-accent/30 focus:border-accent transition-standard"
              >
                <option value="">Jump to…</option>
                {CARD_NAV_ITEMS.filter((c) => showCard(c.key)).map((c) => (
                  <option key={c.key} value={c.key}>{c.label}</option>
                ))}
              </select>
            </div>
          </div>

          {showCard("heatmap") && (
          <Card className="p-5" data-export-card="heatmap">
            <div className="flex items-start justify-between gap-2 mb-1">
              <h2 className="text-sm font-semibold text-slate-800">Field-Wise Performance Heatmap (Peer Scores)</h2>
              <div className="flex items-center gap-2 flex-shrink-0">
                {isMasterAdmin && (
                <CardVisibilityToggle
                  enabled={cardSettings.heatmap !== false}
                  pending={cardSettingsMutation.isPending}
                  onToggle={() => toggleCard("heatmap", cardSettings.heatmap !== false)}
                />
                )}
                {isAdminRole && (
                <CardExportButton cardKey="heatmap" filename="Field-Wise Performance Heatmap" onExport={exportCardAsImage} />
                )}
              </div>
            </div>
            <CalcGuide>
              <p>Each cell is the average Peer Score (1–7) for that field on that parameter.</p>
              <p>
                One week selected → that week's scores. Several weeks selected → each person's own scores are
                averaged across those weeks first, then those per-person averages are averaged again across
                everyone in the field.
              </p>
            </CalcGuide>
            {heatmapQuery.isLoading ? (
              <Spinner />
            ) : heatmapQuery.isError ? (
              <ErrorBanner message="Failed to load heatmap" />
            ) : (
              <>
                <HeatmapCallout rows={heatmapQuery.data.heatmap} />
                <HeatmapGrid rows={heatmapQuery.data.heatmap} />
              </>
            )}
          </Card>
          )}

          {(showCard("sapa") || showCard("quadrant")) && (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {showCard("sapa") && (
            <Card className={`p-5 h-full flex flex-col ${!showCard("quadrant") ? "lg:col-span-2" : ""}`} data-export-card="sapa">
              <div className="flex items-start justify-between gap-2 mb-4">
                <h2 className="text-sm font-semibold text-slate-800">SAPA Distribution by Role</h2>
                <div className="flex items-center gap-2 flex-shrink-0">
                  {isMasterAdmin && (
                  <CardVisibilityToggle
                    enabled={cardSettings.sapa !== false}
                    pending={cardSettingsMutation.isPending}
                    onToggle={() => toggleCard("sapa", cardSettings.sapa !== false)}
                  />
                  )}
                  {isAdminRole && (
                  <CardExportButton cardKey="sapa" filename="SAPA Distribution by Role" onExport={exportCardAsImage} />
                  )}
                </div>
              </div>
              <CalcGuide>
                <p>
                  Each person's SAPA Factor (their own Self score ÷ their Peer score) is averaged across your
                  selected weeks, then classified: above 1.10 = Over-rater, below 0.90 = Under-rater, in between =
                  Aligned.
                </p>
                <p>The bar shows what share of each role falls into each bucket.</p>
              </CalcGuide>
              {sapaQuery.isLoading ? (
                <Spinner />
              ) : sapaQuery.isError ? (
                <ErrorBanner message="Failed to load SAPA distribution" />
              ) : (
                <SapaBars rows={sapaQuery.data.byRole} />
              )}
            </Card>
            )}
            {showCard("quadrant") && (
            <Card className={`p-5 h-full flex flex-col ${!showCard("sapa") ? "lg:col-span-2" : ""}`} data-export-card="quadrant">
              <div className="flex items-start justify-between gap-2 mb-4">
                <h2 className="text-sm font-semibold text-slate-800">Quadrant Analysis — Performance vs Sentiment</h2>
                <div className="flex items-center gap-2 flex-shrink-0">
                  {isMasterAdmin && (
                  <CardVisibilityToggle
                    enabled={cardSettings.quadrant !== false}
                    pending={cardSettingsMutation.isPending}
                    onToggle={() => toggleCard("quadrant", cardSettings.quadrant !== false)}
                  />
                  )}
                  {isAdminRole && (
                  <CardExportButton cardKey="quadrant" filename="Quadrant Analysis" onExport={exportCardAsImage} />
                  )}
                </div>
              </div>
              <CalcGuide>
                <p>X-axis: each person's Total Peer Score, averaged across your selected weeks.</p>
                <p>
                  Y-axis: a sentiment score blended from their peer Trajectory answers (Improved/Declined) and how
                  many Strength vs. Area-of-Improvement tags they received, pooled across your selected weeks. This
                  is a simple formula, not an AI/sentiment model — there isn't one available in this stack.
                </p>
                <div className="bg-white/60 border border-blue-100 rounded px-3 py-3 space-y-3">
                  <Equation lhs="trajectorySignal" num="improved − declined" den="scoredCount" />
                  <Equation lhs="tagSignal" num="strengthTags − weaknessTags" den="strengthTags + weaknessTags" />
                  <Equation lhs="sentiment" rhs="0.5 · trajectorySignal + 0.5 · tagSignal" />
                </div>
                <p>
                  scoredCount is every peer response EXCEPT "Not Applicable" ones (first-time pairings with
                  nothing to compare against) — a "Stayed the Same" answer IS counted in scoredCount, it just
                  contributes 0 to the numerator, so it pulls the signal toward neutral rather than being ignored.
                </p>
                <p>
                  The four quadrants split each axis at the <strong>midpoint by rank</strong> of whoever's currently
                  on the plot — not a fixed midpoint of the scale. This team's ratings run consistently high, so a
                  fixed "half of the max score" split would put almost everyone in Star Performers every week;
                  ranking the current selection and splitting it as close to 50/50 as possible instead always
                  divides the group into four real, relative bands. The split lines on the chart are labeled with
                  their actual current boundary values, and hovering any dot shows the full breakdown behind that
                  person's numbers.
                </p>
                <p>
                  Sentiment in particular is built from small integer tag/trajectory counts, so several people
                  often land on the exact same value — ties at the split point are broken by an arbitrary but fully
                  deterministic rule, not a further merit judgment. The boundary also moves with your week/field
                  selection — someone can land in a different quadrant just because the comparison group changed,
                  not because their own numbers did.
                </p>
              </CalcGuide>
              {quadrantQuery.isLoading ? (
                <Spinner />
              ) : quadrantQuery.isError ? (
                <ErrorBanner message="Failed to load quadrant data" />
              ) : (
                <>
                  <QuadrantPlot points={quadrantQuery.data.points} onExpand={() => setQuadrantExpanded(true)} />
                  {quadrantExpanded && (
                    <Modal
                      title="Quadrant Analysis — Performance vs Sentiment"
                      onClose={() => setQuadrantExpanded(false)}
                      widthClass="max-w-3xl"
                    >
                      <QuadrantPlot points={quadrantQuery.data.points} height={420} />
                    </Modal>
                  )}
                </>
              )}
            </Card>
            )}
          </div>
          )}

          {showCard("parameterAlignment") && (
          <Card className="p-5" data-export-card="parameterAlignment">
            <div className="flex items-start justify-between gap-2 mb-1">
              <h2 className="text-sm font-semibold text-slate-800">Per-Parameter Alignment — Self vs Peer</h2>
              <div className="flex items-center gap-2 flex-shrink-0">
                {isMasterAdmin && (
                <CardVisibilityToggle
                  enabled={cardSettings.parameterAlignment !== false}
                  pending={cardSettingsMutation.isPending}
                  onToggle={() => toggleCard("parameterAlignment", cardSettings.parameterAlignment !== false)}
                />
                )}
                {isAdminRole && (
                <CardExportButton cardKey="parameterAlignment" filename="Per-Parameter Alignment" onExport={exportCardAsImage} />
                )}
              </div>
            </div>
            <p className="text-xs text-slate-500 mb-2">
              For each parameter, what share of the team is Aligned, has Some Gap, or a Large Gap between their
              self-rating and how peers rated them — the same comparison as the individual scorecard, rolled up
              team-wide.
            </p>
            <CalcGuide>
              <p>
                For every scored (person, week) pair in your selection, we take |Self score − Peer score| on that
                parameter (both on the 1–7 scale) and bucket it: 0–1.0 = Aligned, 1.0–2.0 = Some Gap, above 2.0 =
                Large Gap.
              </p>
              <p>
                |Self score − Peer score| — those vertical bars mean "absolute value," i.e., just the size of the
                gap, ignoring which direction it points. If someone self-rated "Domain Knowledge" as 6 and peers
                rated them 4, the gap is 2. If instead peers rated them 6 and they self-rated 4, the gap is still 2 —
                same bucket either way. This measure only captures how big the disagreement is, not who rated higher.
              </p>
              <p>
                <strong>Aligned only measures agreement, not performance</strong> — a self-rating of 3 and a peer
                rating of 3 counts as "Aligned" exactly like a 6-and-6 does, since the point is that self-perception
                matches how peers see them, not whether the score itself is good. To keep a weak-but-agreed score
                from hiding inside a reassuring-looking "Aligned" bar, Aligned is split into two shades: "Aligned
                (Needs Attention)" when BOTH self and peer are below 5 on the 1–7 scale, otherwise "Aligned
                (Strong)". 5 (not the scale's arithmetic midpoint of 4) is the cutoff because this team's real
                ratings cluster tightly high — a plain "below 4" split checked against Week 1 and Week 2 data would
                never fire at all.
              </p>
              <p>
                Several weeks selected → every week someone was scored counts as its own data point (not averaged
                together first), so someone scored in 3 of 5 selected weeks contributes 3 gap readings, one per week.
              </p>
            </CalcGuide>
            {parameterAlignmentQuery.isLoading ? (
              <Spinner />
            ) : parameterAlignmentQuery.isError ? (
              <ErrorBanner message="Failed to load parameter alignment" />
            ) : (
              <ParameterAlignmentBars rows={parameterAlignmentQuery.data.alignment} isMulti={isMulti} />
            )}
            {isMulti && (
              <div className="mt-5 pt-4 border-t border-slate-100">
                <p className="text-xs font-medium text-slate-600 mb-2">
                  % Aligned — trend across your {selectedWeekIds.length} selected weeks
                </p>
                {parameterAlignmentTrendQuery.isLoading ? (
                  <Spinner />
                ) : parameterAlignmentTrendQuery.isError ? (
                  <ErrorBanner message="Failed to load alignment trend" />
                ) : (
                  <ParameterAlignmentTrendChart rows={parameterAlignmentTrendQuery.data.trend} />
                )}
              </div>
            )}
          </Card>
          )}

          {(showCard("teamTags") || showCard("teamFocus")) && (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {showCard("teamTags") && (
            <Card className={`p-5 ${!showCard("teamFocus") ? "lg:col-span-2" : ""}`} data-export-card="teamTags">
              <div className="flex items-start justify-between gap-2 mb-1">
                <h2 className="text-sm font-semibold text-slate-800">Team Strengths & Growth Areas</h2>
                <div className="flex items-center gap-2 flex-shrink-0">
                  {isMasterAdmin && (
                  <CardVisibilityToggle
                    enabled={cardSettings.teamTags !== false}
                    pending={cardSettingsMutation.isPending}
                    onToggle={() => toggleCard("teamTags", cardSettings.teamTags !== false)}
                  />
                  )}
                  {isAdminRole && (
                  <CardExportButton cardKey="teamTags" filename="Team Strengths and Growth Areas" onExport={exportCardAsImage} />
                  )}
                </div>
              </div>
              <p className="text-xs text-slate-500 mb-2">Most-selected Strength and Area of Improvement tags across every peer evaluation in your selection.</p>
              <CalcGuide>
                <p>Counts how many peer evaluations selected each tag, pooled across your selected weeks.</p>
                <p>
                  % is that tag's share of all peer evaluations in the selection — since each evaluation can select
                  up to 3 tags, percentages across different tags don't add up to 100%.
                </p>
              </CalcGuide>
              {teamTagsQuery.isLoading ? (
                <Spinner />
              ) : teamTagsQuery.isError ? (
                <ErrorBanner message="Failed to load team tags" />
              ) : (
                <>
                  <TeamTagsCallout strengths={teamTagsQuery.data.strengths} weaknesses={teamTagsQuery.data.weaknesses} />
                  <OthersBreakdownNote
                    weaknesses={teamTagsQuery.data.weaknesses}
                    strengths={teamTagsQuery.data.strengths}
                    breakdown={teamTagsQuery.data.othersBreakdown}
                  />
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <button
                      type="button"
                      onClick={() => setExpandedTagList("strengths")}
                      className="text-left rounded-lg p-2 -m-2 hover:bg-slate-50 transition-standard"
                    >
                      <p className="text-xs font-medium text-green-700 uppercase tracking-wide mb-2">
                        Top Strengths <span className="text-slate-400 normal-case font-normal">— click to expand</span>
                      </p>
                      <TagRankBars items={teamTagsQuery.data.strengths} color="#22C55E" compact />
                    </button>
                    <button
                      type="button"
                      onClick={() => setExpandedTagList("weaknesses")}
                      className="text-left rounded-lg p-2 -m-2 hover:bg-slate-50 transition-standard"
                    >
                      <p className="text-xs font-medium text-red-700 uppercase tracking-wide mb-2">
                        Top Areas of Improvement <span className="text-slate-400 normal-case font-normal">— click to expand</span>
                      </p>
                      <TagRankBars items={teamTagsQuery.data.weaknesses} color="#EF4444" compact />
                    </button>
                  </div>
                  {expandedTagList && (
                    <Modal
                      title={expandedTagList === "strengths" ? "Top Strengths" : "Top Areas of Improvement"}
                      onClose={() => setExpandedTagList(null)}
                      widthClass="max-w-2xl"
                    >
                      <TagRankBars
                        items={teamTagsQuery.data[expandedTagList]}
                        color={expandedTagList === "strengths" ? "#22C55E" : "#EF4444"}
                      />
                    </Modal>
                  )}
                  {isMulti && (
                    <div className="mt-5 pt-4 border-t border-slate-100">
                      <p className="text-xs font-medium text-slate-600 mb-2">
                        Trend across your {selectedWeekIds.length} selected weeks
                      </p>
                      {teamTagTrendQuery.isLoading ? (
                        <Spinner />
                      ) : teamTagTrendQuery.isError ? (
                        <ErrorBanner message="Failed to load tag trend" />
                      ) : (
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                          <button
                            type="button"
                            onClick={() => setExpandedTrendChart("strengths")}
                            className="text-left rounded-lg p-2 -m-2 hover:bg-slate-50 transition-standard"
                          >
                            <p className="text-[11px] font-medium text-green-700 uppercase tracking-wide mb-1">
                              Top Strengths <span className="text-slate-400 normal-case font-normal">— click to expand</span>
                            </p>
                            <TagTrendChart tags={teamTagTrendQuery.data.strengthTags} data={teamTagTrendQuery.data.strengthTrend} compact />
                          </button>
                          <button
                            type="button"
                            onClick={() => setExpandedTrendChart("weaknesses")}
                            className="text-left rounded-lg p-2 -m-2 hover:bg-slate-50 transition-standard"
                          >
                            <p className="text-[11px] font-medium text-red-700 uppercase tracking-wide mb-1">
                              Top Areas of Improvement <span className="text-slate-400 normal-case font-normal">— click to expand</span>
                            </p>
                            <TagTrendChart tags={teamTagTrendQuery.data.weaknessTags} data={teamTagTrendQuery.data.weaknessTrend} compact />
                          </button>
                        </div>
                      )}
                      {expandedTrendChart && (
                        <Modal
                          title={
                            expandedTrendChart === "strengths"
                              ? "Top Strengths — trend across your selected weeks"
                              : "Top Areas of Improvement — trend across your selected weeks"
                          }
                          onClose={() => setExpandedTrendChart(null)}
                          widthClass="max-w-2xl"
                        >
                          <TagTrendChart
                            tags={expandedTrendChart === "strengths" ? teamTagTrendQuery.data.strengthTags : teamTagTrendQuery.data.weaknessTags}
                            data={expandedTrendChart === "strengths" ? teamTagTrendQuery.data.strengthTrend : teamTagTrendQuery.data.weaknessTrend}
                          />
                        </Modal>
                      )}
                    </div>
                  )}
                </>
              )}
            </Card>
            )}

            {showCard("teamFocus") && (
            <Card className={`p-5 ${!showCard("teamTags") ? "lg:col-span-2" : ""}`} data-export-card="teamFocus">
              <div className="flex items-start justify-between gap-2 mb-1">
                <h2 className="text-sm font-semibold text-slate-800">What the Team Should Focus On</h2>
                <div className="flex items-center gap-2 flex-shrink-0">
                  {isMasterAdmin && (
                  <CardVisibilityToggle
                    enabled={cardSettings.teamFocus !== false}
                    pending={cardSettingsMutation.isPending}
                    onToggle={() => toggleCard("teamFocus", cardSettings.teamFocus !== false)}
                  />
                  )}
                  {isAdminRole && (
                  <CardExportButton cardKey="teamFocus" filename="What the Team Should Focus On" onExport={exportCardAsImage} />
                  )}
                </div>
              </div>
              <p className="text-xs text-slate-500 mb-2">
                Every peer suggestion to "What is the single most impactful action this person could take to
                improve?", sorted into four categories below — nothing is excluded. Peer-only.
              </p>
              <CalcGuide>
                <p>
                  Every suggestion lands in exactly one category, so all four percentages are each a share of the
                  same total (every peer suggestion in your selection) and add up to ~100%:
                </p>
                <ul className="list-disc list-inside space-y-0.5 pl-1">
                  <li><strong>Unique</strong> — a genuine actionable suggestion not already captured by the fixed Weakness tags shown, structured, in Team Strengths & Growth Areas.</li>
                  <li><strong>Repetitive</strong> — an actionable suggestion that just restates one of those fixed tags.</li>
                  <li><strong>Non-answer</strong> — no real content ("Nothing", "None", "All good", and similar).</li>
                  <li><strong>Positive</strong> — says something about the person but proposes no action ("Very calm nature", "Great team player").</li>
                </ul>
                <p>
                  Unique/Repetitive are grouped by shared wording (not exact matches) — there's no AI model in this
                  stack, so two answers phrased quite differently might not group together even if they mean the
                  same thing. Non-answer/Positive is judged by whether the text contains any actionable
                  language ("should", "needs", "attend", "document", ...) — a curated keyword check, not real grammar
                  understanding, so an unusually-phrased suggestion could occasionally land in the wrong category;
                  it's still fully visible either way, just not where you'd expect it.
                </p>
                <p>"Also self-identified" checks a group's wording against every self-evaluation's own suggestion, as a self-awareness signal.</p>
              </CalcGuide>
              {teamFocusSuggestionsQuery.isLoading ? (
                <Spinner />
              ) : teamFocusSuggestionsQuery.isError ? (
                <ErrorBanner message="Failed to load focus suggestions" />
              ) : (
                <TeamFocusSuggestions data={teamFocusSuggestionsQuery.data} />
              )}
            </Card>
            )}
          </div>
          )}

          {showCard("teamMomentum") && (
          <Card className="p-5" data-export-card="teamMomentum">
            <div className="flex items-start justify-between gap-2 mb-1">
              <h2 className="text-sm font-semibold text-slate-800">Team Momentum</h2>
              <div className="flex items-center gap-2 flex-shrink-0">
                {isMasterAdmin && (
                <CardVisibilityToggle
                  enabled={cardSettings.teamMomentum !== false}
                  pending={cardSettingsMutation.isPending}
                  onToggle={() => toggleCard("teamMomentum", cardSettings.teamMomentum !== false)}
                />
                )}
                {isAdminRole && (
                <CardExportButton cardKey="teamMomentum" filename="Team Momentum" onExport={exportCardAsImage} />
                )}
              </div>
            </div>
            <p className="text-xs text-slate-500 mb-2">
              Share of peer Trajectory answers saying the person Improved, Stayed the Same, or Declined compared to
              the week before, pooled across your selection.
            </p>
            <CalcGuide>
              <p>Every peer Trajectory answer in your selected weeks is pooled into one Improved / Stayed the Same / Declined distribution.</p>
              <p>First-time pairings with no prior week to compare against are excluded from the percentages (shown as "excluded" below).</p>
            </CalcGuide>
            {teamTrajectoryQuery.isLoading ? (
              <Spinner />
            ) : teamTrajectoryQuery.isError ? (
              <ErrorBanner message="Failed to load team momentum" />
            ) : (
              <TeamMomentum data={teamTrajectoryQuery.data} />
            )}
          </Card>
          )}

          {showCard("recoveryAfterDip") && (
          <Card className="p-5" data-export-card="recoveryAfterDip">
            <div className="flex items-start justify-between gap-2 mb-1">
              <h2 className="text-sm font-semibold text-slate-800">Recovery After a Dip</h2>
              <div className="flex items-center gap-2 flex-shrink-0">
                {isMasterAdmin && (
                <CardVisibilityToggle
                  enabled={cardSettings.recoveryAfterDip !== false}
                  pending={cardSettingsMutation.isPending}
                  onToggle={() => toggleCard("recoveryAfterDip", cardSettings.recoveryAfterDip !== false)}
                />
                )}
                {isAdminRole && (
                <CardExportButton cardKey="recoveryAfterDip" filename="Recovery After a Dip" onExport={exportCardAsImage} />
                )}
              </div>
            </div>
            <p className="text-xs text-slate-500 mb-2">
              Of every week-over-week drop in a person's own Total Peer Score, what share came back up the very
              next week they were scored. Select 2+ weeks to see this.
            </p>
            <CalcGuide>
              <p>"Recovered" means the score went up the very next week that person was scored — not a causal claim about why.</p>
              <p>Only within your selected weeks — a wider selection (e.g. "Cumulative") sees more of the full cycle's dips.</p>
            </CalcGuide>
            {!isMulti ? (
              <p className="text-sm text-slate-400 text-center py-8">Select 2 or more weeks to see recovery patterns.</p>
            ) : recoveryAfterDipQuery.isLoading ? (
              <Spinner />
            ) : recoveryAfterDipQuery.isError ? (
              <ErrorBanner message="Failed to load recovery data" />
            ) : (
              <RecoveryAfterDip data={recoveryAfterDipQuery.data} />
            )}
          </Card>
          )}

          {(showCard("individualTraits") || showCard("casuFeedback")) && (
          <div className="grid grid-cols-1 gap-4">
            {showCard("individualTraits") && (
            <Card className="p-5" data-export-card="individualTraits">
              <div className="flex items-start justify-between gap-2 mb-1">
                <h2 className="text-sm font-semibold text-slate-800">Most Positive & Most Critical Feedback</h2>
                <div className="flex items-center gap-2 flex-shrink-0">
                  {isMasterAdmin && (
                  <CardVisibilityToggle
                    enabled={cardSettings.individualTraits !== false}
                    pending={cardSettingsMutation.isPending}
                    onToggle={() => toggleCard("individualTraits", cardSettings.individualTraits !== false)}
                  />
                  )}
                  {isAdminRole && (
                  <CardExportButton cardKey="individualTraits" filename="Most Positive and Most Critical Feedback" onExport={exportCardAsImage} />
                  )}
                </div>
              </div>
              <p className="text-xs text-slate-500 mb-2">
                Who peers describe most positively and most critically, combining tag balance and written
                suggestion tone — not just tag counts.
              </p>
              <CalcGuide>
                <p>"Basis" shows the two ingredients behind the % figure: Tags = strength vs. weakness tag mentions received; Suggestions = how many "most impactful action" answers read positive vs. critical.</p>
                <p>A flat, factual-sounding critical remark counts even if it proposes no action (e.g. "Disappointing") — not just suggestions phrased as "should"/"needs to".</p>
                <p>Requires at least 5 combined tag or suggestion data points — too little signal otherwise.</p>
              </CalcGuide>
              {individualTraitsQuery.isLoading ? (
                <Spinner />
              ) : individualTraitsQuery.isError ? (
                <ErrorBanner message="Failed to load trait data" />
              ) : (
                <IndividualTraits data={individualTraitsQuery.data} />
              )}
            </Card>
            )}

            {showCard("casuFeedback") && (
            <Card className="p-5" data-export-card="casuFeedback">
              <div className="flex items-start justify-between gap-2 mb-1">
                <h2 className="text-sm font-semibold text-slate-800">CASU Feedback for the Profiling Team</h2>
                <div className="flex items-center gap-2 flex-shrink-0">
                  {isMasterAdmin && (
                  <CardVisibilityToggle
                    enabled={cardSettings.casuFeedback !== false}
                    pending={cardSettingsMutation.isPending}
                    onToggle={() => toggleCard("casuFeedback", cardSettings.casuFeedback !== false)}
                  />
                  )}
                  {isAdminRole && (
                  <CardExportButton cardKey="casuFeedback" filename="CASU Feedback for the Profiling Team" onExport={exportCardAsImage} />
                  )}
                </div>
              </div>
              <p className="text-xs text-slate-500 mb-2">
                What CASU Anchors/Leads specifically say about Profilers, Group Anchors & Project Leads, per field.
              </p>
              <CalcGuide>
                <p>Only evaluations where a CASU Anchor or CASU Lead is the evaluator, and a Profiler/Group Anchor/Project Lead is the evaluatee.</p>
                <p>CASU Leads never evaluate Profilers directly (see peer-mapping rules) — that pairing has zero data by design, not a gap.</p>
              </CalcGuide>
              {casuFeedbackQuery.isLoading ? (
                <Spinner />
              ) : casuFeedbackQuery.isError ? (
                <ErrorBanner message="Failed to load CASU feedback" />
              ) : (
                <CasuFeedback data={casuFeedbackQuery.data} />
              )}
            </Card>
            )}
          </div>
          )}

          {showCard("completionTrend") && (
          <Card className="p-5" data-export-card="completionTrend">
            <div className="flex items-start justify-between gap-2 mb-1">
              <h2 className="text-sm font-semibold text-slate-800">Weekly Completion % Trend</h2>
              <div className="flex items-center gap-2 flex-shrink-0">
                {isMasterAdmin && (
                <CardVisibilityToggle
                  enabled={cardSettings.completionTrend !== false}
                  pending={cardSettingsMutation.isPending}
                  onToggle={() => toggleCard("completionTrend", cardSettings.completionTrend !== false)}
                />
                )}
                {isAdminRole && (
                <CardExportButton cardKey="completionTrend" filename="Weekly Completion Percent Trend" onExport={exportCardAsImage} />
                )}
              </div>
            </div>
            <p className="text-xs text-slate-500 mb-2">
              Peer and Self evaluation completion rate across your selected weeks, from the Compliance Tracker.
              Select 2+ weeks to see a trend.
            </p>
            <CalcGuide>
              <p>Peer % = total peer evaluations received ÷ total expected, across everyone. Self % = share of people who submitted their self-evaluation.</p>
              <p>A week shows no line if it was never properly closed (no compliance snapshot available).</p>
            </CalcGuide>
            {!isMulti ? (
              <p className="text-sm text-slate-400 text-center py-8">Select 2 or more weeks to see the trend.</p>
            ) : completionTrendQuery.isLoading ? (
              <Spinner />
            ) : completionTrendQuery.isError ? (
              <ErrorBanner message="Failed to load completion trend" />
            ) : (
              <CompletionTrendChart points={completionTrendQuery.data.points} />
            )}
          </Card>
          )}

          {showCard("identicalMutualFeedback") && (
          <Card className="p-5" data-export-card="identicalMutualFeedback">
            <div className="flex items-start justify-between gap-2 mb-1">
              <h2 className="text-sm font-semibold text-slate-800">Identical Mutual Feedback</h2>
              <div className="flex items-center gap-2 flex-shrink-0">
                {isMasterAdmin && (
                <CardVisibilityToggle
                  enabled={cardSettings.identicalMutualFeedback !== false}
                  pending={cardSettingsMutation.isPending}
                  onToggle={() => toggleCard("identicalMutualFeedback", cardSettings.identicalMutualFeedback !== false)}
                />
                )}
                {isAdminRole && (
                <CardExportButton cardKey="identicalMutualFeedback" filename="Identical Mutual Feedback" onExport={exportCardAsImage} />
                )}
              </div>
            </div>
            <p className="text-xs text-slate-500 mb-2">
              Pairs who gave each other the exact same scores and tags the same week — the same signal Data Quality flags, summarized here.
            </p>
            <CalcGuide>
              <p>All 7 scores AND both tag sets matching exactly, in both directions of the same week's pair — real independent agreement on a handful of fields is unremarkable, but all 9 at once is not.</p>
              <p>See the Data Quality tab to review the actual flagged rows.</p>
            </CalcGuide>
            {identicalMutualFeedbackQuery.isLoading ? (
              <Spinner />
            ) : identicalMutualFeedbackQuery.isError ? (
              <ErrorBanner message="Failed to load identical mutual feedback" />
            ) : (
              <IdenticalMutualFeedback data={identicalMutualFeedbackQuery.data} />
            )}
          </Card>
          )}
        </>
      )}
    </div>
  );
}

/** The parameter with the widest combined Some Gap + Large Gap share — surfaced as a one-line callout. */
function widestGapParameter(rows) {
  let best = null;
  for (const r of rows) {
    if (!r.total) continue;
    const someGapPct = Math.round((r.someGap / r.total) * 100);
    const largeGapPct = Math.round((r.largeGap / r.total) * 100);
    const gapPct = someGapPct + largeGapPct;
    if (!best || gapPct > best.gapPct) best = { label: r.label, gapPct, someGapPct, largeGapPct };
  }
  return best;
}

const ALIGNED_STRONG_COLOR = "#16A34A";
const ALIGNED_NEEDS_ATTENTION_COLOR = "#84CC16";

function ParameterAlignmentBars({ rows, isMulti }) {
  if (!rows || rows.every((r) => r.total === 0)) {
    return <p className="text-sm text-slate-400 text-center py-8">No scored data for this selection yet.</p>;
  }
  const totalScored = rows.find((r) => r.total > 0)?.total || 0;
  const callout = widestGapParameter(rows);
  return (
    <div className="space-y-3">
      <p className="text-xs text-slate-400">
        Based on {totalScored} scored (person, week) pair{totalScored === 1 ? "" : "s"}
        {isMulti ? " across your selected weeks." : " this week."}
      </p>
      {callout && callout.gapPct > 0 && (
        <p className="text-xs text-amber-800 bg-amber-50 border border-amber-100 rounded-md px-3 py-2">
          <span className="font-medium">{callout.label}</span> has the widest self-vs-peer gap on the team
          {isMulti ? " across this selection" : " this week"} — {callout.someGapPct}% Some Gap, {callout.largeGapPct}% Large Gap.
        </p>
      )}
      {rows.map((r) => {
        const total = r.total || 1;
        // Needs-Attention's % is computed directly, and Strong is the
        // remainder of the total Aligned share — so the two always sum to
        // exactly the same "% Aligned" this card has always reported,
        // instead of two independently-rounded numbers drifting apart.
        const alignedPct = Math.round((r.aligned / total) * 100);
        const needsAttentionPct = Math.round((r.alignedNeedsAttention / total) * 100);
        const strongPct = alignedPct - needsAttentionPct;
        const someGapPct = Math.round((r.someGap / total) * 100);
        const largeGapPct = Math.max(0, 100 - alignedPct - someGapPct);
        return (
          <div key={r.key}>
            <div className="text-xs text-slate-600 mb-1">{r.label}</div>
            <div className="w-full h-2.5 rounded-full overflow-hidden flex bg-slate-100">
              {strongPct > 0 && (
                <div style={{ width: `${strongPct}%`, background: ALIGNED_STRONG_COLOR }} title={`Aligned (Strong) ${strongPct}%`} />
              )}
              {needsAttentionPct > 0 && (
                <div
                  style={{ width: `${needsAttentionPct}%`, background: ALIGNED_NEEDS_ATTENTION_COLOR }}
                  title={`Aligned (Needs Attention) ${needsAttentionPct}%`}
                />
              )}
              {someGapPct > 0 && <div style={{ width: `${someGapPct}%`, background: "#F59E0B" }} title={`Some Gap ${someGapPct}%`} />}
              {largeGapPct > 0 && <div style={{ width: `${largeGapPct}%`, background: "#EF4444" }} title={`Large Gap ${largeGapPct}%`} />}
            </div>
          </div>
        );
      })}
      <div className="flex gap-4 justify-center pt-1 flex-wrap">
        <span className="flex items-center gap-1 text-xs text-slate-500"><span className="w-2 h-2 rounded-full inline-block" style={{ background: ALIGNED_STRONG_COLOR }} /> Aligned (Strong)</span>
        <span className="flex items-center gap-1 text-xs text-slate-500"><span className="w-2 h-2 rounded-full inline-block" style={{ background: ALIGNED_NEEDS_ATTENTION_COLOR }} /> Aligned (Needs Attention)</span>
        <span className="flex items-center gap-1 text-xs text-slate-500"><span className="w-2 h-2 rounded-full inline-block" style={{ background: "#F59E0B" }} /> Some Gap</span>
        <span className="flex items-center gap-1 text-xs text-slate-500"><span className="w-2 h-2 rounded-full inline-block" style={{ background: "#EF4444" }} /> Large Gap</span>
      </div>
    </div>
  );
}

/** Multi-week % Aligned trend, one line per parameter — shown once more than one week is selected. */
function ParameterAlignmentTrendChart({ rows }) {
  if (!rows || rows.length === 0) return <p className="text-sm text-slate-400 text-center py-6">No data for this selection yet.</p>;
  return (
    <ResponsiveContainer width="100%" height={260}>
      <LineChart data={rows}>
        <CartesianGrid strokeDasharray="3 3" stroke="#f0f0f0" />
        <XAxis dataKey="weekLabel" tick={{ fontSize: 11 }} />
        <YAxis domain={[0, 100]} tick={{ fontSize: 11 }} unit="%" />
        <Tooltip contentStyle={{ fontSize: 12 }} formatter={(v) => (v === null || v === undefined ? "—" : `${v}%`)} />
        <Legend iconSize={8} wrapperStyle={{ fontSize: 10 }} formatter={(key) => SHORT_PARAM_LABELS[key] ?? key} />
        {PARAM_FIELDS.map((p, i) => (
          <Line
            key={p.key}
            type="monotone"
            dataKey={p.key}
            name={SHORT_PARAM_LABELS[p.key] ?? p.key}
            stroke={TREND_COLORS[i % TREND_COLORS.length]}
            strokeWidth={2}
            dot={{ r: 2.5 }}
            connectNulls
          />
        ))}
      </LineChart>
    </ResponsiveContainer>
  );
}

/** compact: used for the small in-card preview, where legend space is
 * tight — truncates each tag to a short label; the modal opened by
 * clicking it (see "click to expand" above) renders the same chart
 * without `compact`, taller and with a full-text color key below so every
 * tag's complete wording is readable. */
function TagTrendChart({ tags, data, compact = false }) {
  if (!data || data.length === 0 || !tags || tags.length === 0) {
    return <p className="text-xs text-slate-400 text-center py-6">No data for this selection yet.</p>;
  }
  return (
    <>
      <ResponsiveContainer width="100%" height={compact ? 220 : 320}>
        <LineChart data={data}>
          <CartesianGrid strokeDasharray="3 3" stroke="#f0f0f0" />
          <XAxis dataKey="weekLabel" tick={{ fontSize: 11 }} />
          <YAxis tick={{ fontSize: 11 }} allowDecimals={false} />
          <Tooltip contentStyle={{ fontSize: 12 }} />
          {compact && <Legend iconSize={8} wrapperStyle={{ fontSize: 10 }} formatter={(tag) => shortTagLabel(tag)} />}
          {tags.map((tag, i) => (
            <Line key={tag} type="monotone" dataKey={tag} name={tag} stroke={TREND_COLORS[i % TREND_COLORS.length]} strokeWidth={2} dot={{ r: 2.5 }} connectNulls />
          ))}
        </LineChart>
      </ResponsiveContainer>
      {!compact && (
        <div className="mt-3 space-y-1.5 border-t border-slate-100 pt-3">
          {tags.map((tag, i) => (
            <div key={tag} className="flex items-center gap-2 text-xs text-slate-700">
              <span className="w-2.5 h-2.5 rounded-full flex-shrink-0" style={{ background: TREND_COLORS[i % TREND_COLORS.length] }} />
              <span className="leading-snug">{tag}</span>
            </div>
          ))}
        </div>
      )}
    </>
  );
}

/** One-line callout naming the single most-recognized strength and most-flagged growth area. */
function TeamTagsCallout({ strengths, weaknesses }) {
  if (!strengths?.length && !weaknesses?.length) return null;
  return (
    <p className="text-xs text-slate-600 bg-slate-50 border border-slate-100 rounded-md px-3 py-2 mb-3">
      {strengths?.length ? (
        <>
          Most recognized: <span className="font-medium">"{strengths[0].tag}"</span>.{" "}
        </>
      ) : null}
      {weaknesses?.length ? (
        <>
          Most flagged to improve: <span className="font-medium">"{weaknesses[0].tag}"</span>.
        </>
      ) : null}
    </p>
  );
}

/**
 * "Others" looks like a hidden recurring theme in the tag-frequency bars,
 * but it's really just a catch-all free-text box — most of what's typed
 * into it turns out to be a disguised non-answer ("NA", "None", ".")
 * rather than a genuine new concern. Only shown when "Others" is actually
 * in the top-N list for strengths or weaknesses.
 */
function OthersBreakdownNote({ strengths, weaknesses, breakdown }) {
  if (!breakdown) return null;
  const inTopList = (list) => (list || []).some((r) => r.tag === "Others");
  const notes = [];
  if (inTopList(weaknesses) && breakdown.weaknesses.total > 0) notes.push({ side: "Areas of Improvement", ...breakdown.weaknesses });
  if (inTopList(strengths) && breakdown.strengths.total > 0) notes.push({ side: "Strengths", ...breakdown.strengths });
  if (notes.length === 0) return null;
  return (
    <div className="space-y-1.5 mb-3">
      {notes.map((n) => {
        const nonAnswerPct = Math.round((n.nonAnswerCount / n.total) * 100);
        return (
          <p key={n.side} className="text-xs text-amber-800 bg-amber-50 border border-amber-100 rounded-md px-3 py-2">
            "Others" ({n.side}) isn't really a hidden theme — {nonAnswerPct}% of it ({n.nonAnswerCount} of {n.total}) is
            "NA"/"None"/similar typed into free text instead of the dedicated "None" tag.
            {n.genuineSamples.length > 0 && (
              <> Genuine examples: {n.genuineSamples.slice(0, 3).map((s) => `"${s}"`).join(", ")}.</>
            )}
          </p>
        );
      })}
    </div>
  );
}

/** One-line callout naming the strongest and weakest field/parameter cell in the heatmap. */
function HeatmapCallout({ rows }) {
  if (!rows || rows.length === 0) return null;
  let best = null;
  let worst = null;
  for (const row of rows) {
    for (const label of PARAM_LABELS) {
      const v = row[label];
      if (v === undefined || v === null) continue;
      if (!best || v > best.value) best = { field: row.field, param: label, value: v };
      if (!worst || v < worst.value) worst = { field: row.field, param: label, value: v };
    }
  }
  if (!best || !worst) return null;
  return (
    <p className="text-xs text-slate-500 mb-3">
      Strongest cell: <span className="font-medium text-slate-700">{best.field}</span> on {best.param} (
      {best.value.toFixed(1)}). Weakest cell: <span className="font-medium text-slate-700">{worst.field}</span> on{" "}
      {worst.param} ({worst.value.toFixed(1)}).
    </p>
  );
}

const FOCUS_CATEGORIES = [
  { key: "unique", label: "Unique", color: NAV },
  { key: "repetitive", label: "Repetitive", color: "#8B5CF6" },
  { key: "nonAnswer", label: "Non-answer", color: "#94A3B8" },
  { key: "positive", label: "Positive", color: ACCENT },
];

/** Every peer "focus" suggestion, sorted into four always-visible categories — replacing both the old word cloud and the later version that silently excluded some responses. */
function TeamFocusSuggestions({ data }) {
  if (!data || data.totalPeerSuggestions === 0) {
    return <p className="text-sm text-slate-400 text-center py-8">No suggestions submitted yet in this selection.</p>;
  }
  const { unique, repetitive, nonAnswer, positive } = data.categories;
  return (
    <div>
      <div className="w-full h-2.5 rounded-full overflow-hidden flex bg-slate-100 mb-4">
        {FOCUS_CATEGORIES.map(
          (c) =>
            data.categories[c.key].pct > 0 && (
              <div
                key={c.key}
                style={{ width: `${data.categories[c.key].pct}%`, background: c.color }}
                title={`${c.label} ${formatPct(data.categories[c.key].pct, data.categories[c.key].count)}`}
              />
            )
        )}
      </div>
      <div className="space-y-2.5">
        <FocusRankedGroup title="Unique Suggestions" color={NAV} count={unique.count} pct={unique.pct} items={unique.items} />
        <FocusRankedGroup title="Repetitive Suggestions" color="#8B5CF6" count={repetitive.count} pct={repetitive.pct} items={repetitive.items} />
        <FocusRawGroup title="Non-answer Suggestions" color="#94A3B8" count={nonAnswer.count} pct={nonAnswer.pct} texts={nonAnswer.texts} />
        <FocusRawGroup title="Positive Suggestions" color={ACCENT} count={positive.count} pct={positive.pct} texts={positive.texts} />
      </div>
      <p className="text-[11px] text-slate-400 pt-2">
        Based on {data.totalPeerSuggestions} peer suggestion{data.totalPeerSuggestions === 1 ? "" : "s"}
        {data.totalSelfSuggestions > 0 ? ` · compared against ${data.totalSelfSuggestions} self-evaluations` : ""}.
      </p>
    </div>
  );
}

/** Click-to-expand ranked list for the Unique/Repetitive focus categories — same pattern as SapaBars. */
function FocusRankedGroup({ title, color, count, pct, items }) {
  const [open, setOpen] = useState(false);
  const top = items.length ? items[0].count : 0;
  return (
    <div className="border border-slate-100 rounded-lg p-3">
      <button onClick={() => setOpen((v) => !v)} className="w-full flex items-center gap-1.5 text-left" disabled={items.length === 0}>
        <span className="w-2 h-2 rounded-full flex-shrink-0" style={{ background: color }} />
        <span className="text-xs font-semibold text-slate-700">{title}</span>
        <span className="text-xs text-slate-400">({count} · {formatPct(pct, count)})</span>
        {items.length > 0 && <span className="text-slate-400 text-xs ml-auto">{open ? "▲" : "▼"}</span>}
      </button>
      {items.length === 0 ? (
        <p className="text-xs text-slate-400 mt-1.5">None in this selection.</p>
      ) : open ? (
        <div className="space-y-2.5 max-h-[28rem] overflow-y-auto mt-2.5 -mx-1 px-1">
          {items.map((item, i) => (
            <div key={i} className="border border-slate-100 rounded-lg p-2.5">
              <p className="text-xs text-slate-700 mb-1.5">{item.text}</p>
              {item.matchedTag && <p className="text-[11px] text-purple-600 mb-1">Echoes tag: "{item.matchedTag}"</p>}
              <div className="flex items-center gap-2">
                <div className="flex-1 bg-slate-100 rounded-full h-1.5">
                  <div className="h-1.5 rounded-full" style={{ width: `${top > 0 ? (item.count / top) * 100 : 0}%`, background: color }} />
                </div>
                <span className="text-[11px] text-slate-400 flex-shrink-0">{item.count} · {formatPct(item.pct, item.count)}</span>
              </div>
              {item.selfOverlapCount > 0 && (
                <p className="text-[11px] text-slate-400 mt-1">
                  Also self-identified in {formatPct(item.selfOverlapPct, item.selfOverlapCount)} of self-evaluations.
                </p>
              )}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/** Click-to-expand raw-quotes list for the Non-answer/Positive focus categories — these are collated as one group, not ranked individually. */
function FocusRawGroup({ title, color, count, pct, texts }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="border border-slate-100 rounded-lg p-3">
      <button onClick={() => setOpen((v) => !v)} className="w-full flex items-center gap-1.5 text-left" disabled={texts.length === 0}>
        <span className="w-2 h-2 rounded-full flex-shrink-0" style={{ background: color }} />
        <span className="text-xs font-semibold text-slate-700">{title}</span>
        <span className="text-xs text-slate-400">({count} · {formatPct(pct, count)})</span>
        {texts.length > 0 && <span className="text-slate-400 text-xs ml-auto">{open ? "▲" : "▼"}</span>}
      </button>
      {texts.length === 0 ? (
        <p className="text-xs text-slate-400 mt-1.5">None in this selection.</p>
      ) : open ? (
        <div className="flex flex-wrap gap-1.5 mt-2.5 max-h-[16rem] overflow-y-auto">
          {texts.map((t, i) => (
            <span key={i} className="px-2 py-0.5 rounded-md text-[11px] bg-slate-50 border border-slate-100 text-slate-700">
              {t}
            </span>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/** compact: used for the small in-card preview, where space is tight —
 * clips each tag to one line so the list stays scannable; the modal
 * opened by clicking it (see "click to expand" above) renders the same
 * list without `compact`, showing every tag's full wording in full. */
function TagRankBars({ items, color, compact = false }) {
  if (!items || items.length === 0) {
    return <p className="text-xs text-slate-400">No tags selected in this range.</p>;
  }
  const top = items[0].count;
  return (
    <div className="space-y-3">
      {items.map((t) => (
        <div key={t.tag}>
          <div className={`flex items-start justify-between gap-2 mb-1 ${compact ? "min-w-0" : ""}`}>
            <span className={`text-xs text-slate-700 ${compact ? "truncate min-w-0" : "leading-snug"}`}>{t.tag}</span>
            <span className="text-xs text-slate-400 flex-shrink-0">{t.count} · {formatPct(t.pct, t.count)}</span>
          </div>
          <div className="w-full bg-slate-100 rounded-full h-1.5">
            <div className="h-1.5 rounded-full" style={{ width: `${top > 0 ? (t.count / top) * 100 : 0}%`, background: color }} />
          </div>
        </div>
      ))}
    </div>
  );
}

/** Master-Admin-only per-card on/off switch for Team-Wide Analytics — off hides that card project-wide for every other Admin, Project Lead, and CASU Lead; the Master Admin keeps seeing it regardless, with this control, so it's never possible to lose track of what's hidden. */
function CardVisibilityToggle({ enabled, pending, onToggle }) {
  return (
    <span className="flex items-center gap-1.5 flex-shrink-0">
      <span className={`text-[10px] font-medium uppercase tracking-wide ${enabled ? "text-emerald-600" : "text-slate-400"}`}>
        {enabled ? "Visible to all" : "Hidden"}
      </span>
      <ToggleSwitch
        checked={enabled}
        onChange={onToggle}
        disabled={pending}
        label={enabled ? "Hide this card from everyone else" : "Show this card to everyone"}
      />
    </span>
  );
}

/** Admin/Master-Admin-only "download as image" button for an Analytics card — see exportCardAsImage. */
function CardExportButton({ cardKey, filename, onExport }) {
  return (
    <button
      type="button"
      onClick={() => onExport(cardKey, filename)}
      title="Download this card as an image"
      aria-label="Download this card as an image"
      data-export-exclude="true"
      className="flex-shrink-0 text-slate-400 hover:text-slate-600 p-1 -m-1 rounded hover:bg-slate-100 transition-standard"
    >
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
        <path d="M12 3v12m0 0l-4-4m4 4l4-4M4 21h16" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </button>
  );
}

/** Small "ⓘ" affordance with a native hover/focus tooltip — for a one-line explanation that doesn't need its own collapsible CalcGuide section. */
function InfoTooltip({ text }) {
  return (
    <span
      title={text}
      tabIndex={0}
      className="inline-flex items-center justify-center w-4 h-4 rounded-full border border-slate-300 text-slate-400 text-[10px] leading-none cursor-help hover:border-slate-400 hover:text-slate-600 transition-standard flex-shrink-0"
      aria-label={text}
    >
      i
    </span>
  );
}

/** Collapsible "How is this calculated?" explainer — same toggle+box pattern as Week Management's "Correcting an older week?" guide. */
function CalcGuide({ children }) {
  const [show, setShow] = useState(false);
  return (
    <div className="mb-3">
      <button onClick={() => setShow((v) => !v)} className="text-xs font-medium text-nav hover:text-accent transition-standard">
        {show ? "Hide guide" : "How is this calculated?"}
      </button>
      {show && <div className="mt-2 text-xs text-slate-600 bg-blue-50 border border-blue-100 rounded-lg p-3 space-y-1.5">{children}</div>}
    </div>
  );
}

/** A single textbook-style fraction: numerator over denominator, divided by a rule. */
function Frac({ num, den }) {
  return (
    <span className="inline-flex flex-col items-center align-middle mx-1 text-center leading-tight not-italic">
      <span className="px-1 whitespace-nowrap">{num}</span>
      <span className="border-t border-slate-500 w-full px-1 whitespace-nowrap">{den}</span>
    </span>
  );
}

/**
 * One line of a formula, typeset like a textbook equation rather than a
 * plain-text `a = b / c` string — italic serif for the named quantities
 * (the usual math-notation convention), upright for operators/numbers.
 * Pass either `rhs` (a plain right-hand side) or `num`+`den` (rendered as
 * a stacked fraction via Frac).
 */
function Equation({ lhs, rhs, num, den }) {
  return (
    <div className="flex items-center flex-wrap gap-1.5 font-serif italic text-[13px] text-slate-700">
      <span>{lhs}</span>
      <span className="not-italic">=</span>
      {rhs ? <span className="not-italic">{rhs}</span> : <Frac num={num} den={den} />}
    </div>
  );
}

function TeamMomentum({ data }) {
  if (!data || data.scoredTotal === 0) {
    return <p className="text-sm text-slate-400 text-center py-4">Not enough data yet — first scored week, or no prior week to compare against.</p>;
  }
  const { counts, scoredTotal } = data;
  const pct = (n) => Math.round((n / scoredTotal) * 100);
  const excluded = data.total - scoredTotal;
  return (
    <div>
      <div className="w-full h-3 rounded-full overflow-hidden flex bg-slate-100 mb-2">
        <div style={{ width: `${pct(counts.improved)}%`, background: "#22C55E" }} title={`Improved ${pct(counts.improved)}%`} />
        <div style={{ width: `${pct(counts.stayed_same)}%`, background: "#94A3B8" }} title={`Stayed the Same ${pct(counts.stayed_same)}%`} />
        <div style={{ width: `${pct(counts.declined)}%`, background: "#EF4444" }} title={`Declined ${pct(counts.declined)}%`} />
      </div>
      <div className="flex justify-center gap-4 text-xs text-slate-600 flex-wrap">
        <span><span className="font-semibold text-green-700">{pct(counts.improved)}%</span> Improved</span>
        <span><span className="font-semibold text-slate-500">{pct(counts.stayed_same)}%</span> Stayed the Same</span>
        <span><span className="font-semibold text-red-600">{pct(counts.declined)}%</span> Declined</span>
      </div>
      {excluded > 0 && (
        <p className="text-[11px] text-slate-400 text-center mt-2">
          {excluded} response{excluded === 1 ? "" : "s"} excluded — first-time pairing, no prior week to compare.
        </p>
      )}
    </div>
  );
}

function SapaBars({ rows }) {
  const [expandedKey, setExpandedKey] = useState(null);
  if (!rows.length) return <p className="text-sm text-slate-400">No SAPA data for this week yet.</p>;
  return (
    // h-full + justify-between so the role rows spread out to fill whatever
    // height the card ends up (matched to its taller Quadrant sibling by the
    // grid), instead of stacking tight at a fixed gap and leaving dead space
    // below — same content, no card-height mismatch.
    <div className="h-full flex flex-col justify-between">
      <div className="flex-1 flex flex-col justify-between gap-4">
        {rows.map((r) => {
          const isOpen = expandedKey === r.key;
          return (
            <div key={r.key}>
              <button
                onClick={() => setExpandedKey(isOpen ? null : r.key)}
                className="w-full text-left"
              >
                <div className="flex justify-between text-xs text-slate-600 mb-1">
                  <span className="capitalize">{ROLE_LABELS[r.key] || r.key.replace(/_/g, " ")}</span>
                  <span>avg {r.avg ?? "—"} {isOpen ? "▲" : "▼"}</span>
                </div>
                <div className="flex h-3 rounded-full overflow-hidden bg-slate-100">
                  <div style={{ width: `${r.over}%`, background: "#EF4444" }} title={`Over-raters ${r.over}%`} />
                  <div style={{ width: `${r.aligned}%`, background: "#22C55E" }} title={`Aligned ${r.aligned}%`} />
                  <div style={{ width: `${r.under}%`, background: "#3B82F6" }} title={`Under-raters ${r.under}%`} />
                </div>
              </button>
              {isOpen && r.members && (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 mt-2">
                  <SapaMemberGroup label="Over-raters" color="#EF4444" members={r.members.over} />
                  <SapaMemberGroup label="Aligned" color="#22C55E" members={r.members.aligned} />
                  <SapaMemberGroup label="Under-raters" color="#3B82F6" members={r.members.under} />
                </div>
              )}
            </div>
          );
        })}
      </div>
      <div className="flex gap-3 text-xs text-slate-500 pt-4">
        <span className="flex items-center gap-1"><span className="w-2 h-2 rounded-full bg-red-500 inline-block" /> Over-raters</span>
        <span className="flex items-center gap-1"><span className="w-2 h-2 rounded-full bg-green-500 inline-block" /> Aligned</span>
        <span className="flex items-center gap-1"><span className="w-2 h-2 rounded-full bg-blue-500 inline-block" /> Under-raters</span>
      </div>
    </div>
  );
}

function SapaMemberGroup({ label, color, members }) {
  return (
    <div className="border border-slate-200 rounded-lg p-2">
      <div className="flex items-center gap-1.5 mb-1.5">
        <span className="w-2 h-2 rounded-full flex-shrink-0" style={{ background: color }} />
        <span className="text-[11px] font-semibold text-slate-700">{label}</span>
        <span className="text-[11px] text-slate-400">({members.length})</span>
      </div>
      {members.length === 0 ? (
        <p className="text-[11px] text-slate-400">No one here.</p>
      ) : (
        <div className="flex flex-wrap gap-1">
          {members.map((m) => (
            <span key={m.id} title={`SAPA ${m.sapa.toFixed(2)}`} className="px-1.5 py-0.5 rounded text-[10px] bg-slate-50 border border-slate-100 text-slate-700">
              {m.name}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

/** Custom recharts dot renderer for a person's recovery trend — highlights
 * every dip week in red (not recovered) or green (recovered the next
 * scored week), leaving every other point as a plain small navy dot. */
function RecoveryDot({ cx, cy, payload, dipsByWeek }) {
  const dip = dipsByWeek.get(payload.weekNumber);
  if (!dip) return <circle cx={cx} cy={cy} r={2.5} fill={NAV} />;
  return <circle cx={cx} cy={cy} r={4.5} fill={dip.recovered ? "#16A34A" : "#DC2626"} stroke="#fff" strokeWidth={1} />;
}

function RecoveryUserChart({ user }) {
  const dipsByWeek = new Map(user.dips.map((d) => [d.atWeekNumber, d]));
  return (
    <div>
      <ResponsiveContainer width="100%" height={340}>
        <LineChart data={user.series}>
          <CartesianGrid strokeDasharray="3 3" vertical={false} />
          <XAxis dataKey="label" tick={{ fontSize: 11 }} />
          <YAxis tick={{ fontSize: 11 }} />
          <Tooltip />
          <Line
            type="monotone"
            dataKey="totalPeer"
            name="Total Peer Score"
            stroke={NAV}
            strokeWidth={2}
            dot={({ key, cx, cy, payload }) => <RecoveryDot key={key} cx={cx} cy={cy} payload={payload} dipsByWeek={dipsByWeek} />}
          />
        </LineChart>
      </ResponsiveContainer>
      <div className="flex items-center gap-4 text-[11px] text-slate-500 mt-1">
        <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-full inline-block" style={{ background: "#DC2626" }} /> Dip, not recovered</span>
        <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-full inline-block" style={{ background: "#16A34A" }} /> Dip, recovered next scored week</span>
      </div>
    </div>
  );
}

function RecoveryAfterDip({ data }) {
  const { dipCount, recoveredCount, recoveryPct, userSeries } = data;
  const [selectedUser, setSelectedUser] = useState(null);
  if (dipCount === 0) {
    return <p className="text-sm text-slate-400 text-center py-8">No score dips in this selection.</p>;
  }
  const withDips = [...userSeries].filter((u) => u.dips.length > 0).sort((a, b) => b.dips.length - a.dips.length);
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-3 gap-3">
        <StatCard label="Dips" value={dipCount} />
        <StatCard label="Recovered" value={recoveredCount} />
        <StatCard label="Recovery Rate" value={`${recoveryPct}%`} tone="success" />
      </div>
      <div>
        <p className="text-xs font-medium text-slate-600 mb-2">
          Everyone with at least one dip in this selection — click a row to see their full score trend.
        </p>
        <div className="overflow-x-auto max-h-[22rem] overflow-y-auto">
          <table className="w-full text-xs">
            <thead className="sticky top-0 bg-white">
              <tr className="text-left text-slate-500 border-b border-slate-100">
                <th className="py-1.5 pr-2">Name</th>
                <th className="py-1.5 pr-2">Role</th>
                <th className="py-1.5 pr-2">Field</th>
                <th className="py-1.5 pr-2 text-right">Dips</th>
                <th className="py-1.5 text-right">Recovered</th>
              </tr>
            </thead>
            <tbody>
              {withDips.map((u) => (
                <tr
                  key={u.id}
                  onClick={() => setSelectedUser(u)}
                  className="border-b border-slate-50 cursor-pointer hover:bg-slate-50 transition-standard"
                >
                  <td className="py-1.5 pr-2 text-slate-800">{u.name}</td>
                  <td className="py-1.5 pr-2 text-slate-500">{ROLE_LABELS[u.role] || u.role}</td>
                  <td className="py-1.5 pr-2 text-slate-500">{u.field || "—"}</td>
                  <td className="py-1.5 pr-2 text-right text-slate-700">{u.dips.length}</td>
                  <td className="py-1.5 text-right text-slate-700">{u.dips.filter((d) => d.recovered).length}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      {selectedUser && (
        <Modal
          title={`${selectedUser.name} — Score Trend`}
          onClose={() => setSelectedUser(null)}
          widthClass="max-w-2xl"
        >
          <p className="text-xs text-slate-500 mb-3">
            {ROLE_LABELS[selectedUser.role] || selectedUser.role}
            {selectedUser.field ? ` · ${selectedUser.field}` : ""} · {selectedUser.dips.length} dip
            {selectedUser.dips.length === 1 ? "" : "s"}, {selectedUser.dips.filter((d) => d.recovered).length} recovered
          </p>
          <RecoveryUserChart user={selectedUser} />
        </Modal>
      )}
    </div>
  );
}

function traitBasis(p) {
  const tagTotal = p.strengthCount + p.weaknessCount;
  const suggTotal = p.posCount + p.critCount;
  const parts = [];
  if (tagTotal) parts.push(`Tags: ${p.strengthCount}S/${p.weaknessCount}W (${Math.round((p.strengthCount / tagTotal) * 100)}%)`);
  if (suggTotal) parts.push(`Suggestions: ${p.posCount}pos/${p.critCount}crit (${Math.round((p.posCount / suggTotal) * 100)}%)`);
  return parts.join(" · ");
}

function traitQuote(p, positive) {
  const texts = positive ? p.posTexts : p.critTexts;
  if (!texts || texts.length === 0) return "—";
  return `“${texts[0]}”`;
}

function IndividualTraitsTable({ people, positive }) {
  if (!people || people.length === 0) return <p className="text-xs text-slate-400">Not enough data yet.</p>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-xs table-fixed">
        <colgroup>
          <col className="w-[19%]" />
          <col className="w-[11%]" />
          <col className="w-[9%]" />
          <col className="w-[23%]" />
          <col className="w-[38%]" />
        </colgroup>
        <thead>
          <tr className={`text-left border-b ${positive ? "border-green-100" : "border-red-100"}`}>
            <th className="py-1.5 pr-2">Name</th>
            <th className="py-1.5 pr-2">Role</th>
            <th className="py-1.5 pr-2 text-center">% positive</th>
            <th className="py-1.5 pr-2">Basis</th>
            <th className="py-1.5">Representative quote</th>
          </tr>
        </thead>
        <tbody>
          {people.map((p) => (
            <tr key={p.id} className="border-b border-slate-50">
              <td className="py-1.5 pr-2 text-slate-800" title={p.name}>{p.name}</td>
              <td className="py-1.5 pr-2 text-slate-500 truncate">{ROLE_LABELS[p.role] || p.role}</td>
              <td className={`py-1.5 pr-2 text-center font-medium ${positive ? "text-green-700" : "text-red-700"}`}>{p.combined}%</td>
              <td className="py-1.5 pr-2 text-slate-500">{traitBasis(p)}</td>
              <td className="py-1.5 text-slate-600 italic">{traitQuote(p, positive)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function IndividualTraits({ data }) {
  const { mostPositive, mostCritical } = data;
  return (
    <div className="space-y-4">
      <div>
        <p className="text-xs font-medium text-green-700 uppercase tracking-wide mb-2">Most Positive</p>
        <IndividualTraitsTable people={mostPositive} positive />
      </div>
      <div>
        <p className="text-xs font-medium text-red-700 uppercase tracking-wide mb-2">Most Critical</p>
        <IndividualTraitsTable people={mostCritical} positive={false} />
      </div>
    </div>
  );
}

function casuPositivityTone(pct) {
  if (pct >= 65) return { bg: "bg-green-50", border: "border-green-200", text: "text-green-700" };
  if (pct >= 45) return { bg: "bg-amber-50", border: "border-amber-200", text: "text-amber-700" };
  return { bg: "bg-red-50", border: "border-red-200", text: "text-red-700" };
}

function CasuFeedback({ data }) {
  const { totalEvaluations, pairCounts, fields } = data;
  if (!fields || fields.length === 0) {
    return <p className="text-sm text-slate-400 text-center py-8">No CASU feedback for the Profiling team in this selection.</p>;
  }
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-3 text-xs text-slate-500">
        <span className="font-medium text-slate-700">{totalEvaluations} total evaluations</span>
        {Object.entries(pairCounts).map(([pair, count]) => (
          <span key={pair}>{pair.replace("->", " → ")}: {count}</span>
        ))}
      </div>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        {fields.map((f) => {
          const tone = casuPositivityTone(f.overallPositivePct);
          return (
            <div key={f.field} className="border border-slate-200 rounded-lg p-3.5">
              <div className="flex items-start justify-between gap-2 mb-2.5">
                <div>
                  <p className="text-sm font-semibold text-slate-800">{f.field}</p>
                  <p className="text-[11px] text-slate-400">{f.memberCount} member{f.memberCount === 1 ? "" : "s"}</p>
                </div>
                <span className={`text-xs font-semibold px-2 py-0.5 rounded-full border whitespace-nowrap ${tone.bg} ${tone.border} ${tone.text}`}>
                  {f.overallPositivePct}% positive
                </span>
              </div>
              <div className="space-y-1.5">
                <div className="flex items-start gap-1.5">
                  <span className="w-1.5 h-1.5 rounded-full bg-green-500 mt-1 flex-shrink-0" />
                  <p className="text-xs text-slate-600">
                    <span className="font-medium text-slate-800">{f.mostAppreciated?.name || "—"}</span> is most appreciated
                    {f.mostAppreciated && traitQuote(f.mostAppreciated, true) !== "—" ? (
                      <span className="italic text-slate-500"> — {traitQuote(f.mostAppreciated, true)}</span>
                    ) : ""}
                  </p>
                </div>
                <div className="flex items-start gap-1.5">
                  <span className="w-1.5 h-1.5 rounded-full bg-red-500 mt-1 flex-shrink-0" />
                  <p className="text-xs text-slate-600">
                    <span className="font-medium text-slate-800">{f.mostCriticized?.name || "—"}</span> draws the most criticism
                    {f.mostCriticized && traitQuote(f.mostCriticized, false) !== "—" ? (
                      <span className="italic text-slate-500"> — {traitQuote(f.mostCriticized, false)}</span>
                    ) : ""}
                  </p>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function CompletionTrendChart({ points }) {
  if (!points || points.every((p) => p.peerPct === null && p.selfPct === null)) {
    return <p className="text-sm text-slate-400 text-center py-8">No completion data for these weeks.</p>;
  }
  return (
    <ResponsiveContainer width="100%" height={300}>
      <LineChart data={points} margin={{ top: 5, right: 25, bottom: 20, left: 0 }}>
        <CartesianGrid strokeDasharray="3 3" stroke="#F1F5F9" />
        <XAxis dataKey="label" tick={{ fontSize: 10.5 }} interval={0} angle={-35} textAnchor="end" height={55} padding={{ right: 15 }} />
        <YAxis domain={[0, 100]} tick={{ fontSize: 11 }} unit="%" />
        <Tooltip />
        <Legend wrapperStyle={{ fontSize: 11 }} />
        <Line type="monotone" dataKey="peerPct" name="Peer evaluations" stroke={ACCENT} strokeWidth={2} dot={{ r: 3 }} connectNulls />
        <Line type="monotone" dataKey="selfPct" name="Self evaluations" stroke="#F97316" strokeWidth={2} dot={{ r: 3 }} connectNulls />
      </LineChart>
    </ResponsiveContainer>
  );
}

function IdenticalMutualFeedbackDetail({ pair }) {
  return (
    <div className="space-y-4">
      <p className="text-xs text-slate-500">
        Every score and tag below matched exactly between {pair.userA}'s evaluation of {pair.userB} and {pair.userB}'s
        evaluation of {pair.userA} that same week.
      </p>
      {pair.instances.map((inst, i) => (
        <div key={i} className="border border-slate-200 rounded-lg p-3.5">
          <p className="text-xs font-semibold text-slate-700 mb-2">{inst.weekLabel || `Week ${inst.weekId}`}</p>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-x-4 gap-y-1 mb-2.5 text-xs">
            {PARAM_FIELDS.map((p) => (
              <div key={p.key} className="flex justify-between gap-2">
                <span className="text-slate-500">{p.label}</span>
                <span className="font-medium text-slate-800">{inst.scores[p.key]}</span>
              </div>
            ))}
          </div>
          <div className="text-xs text-slate-600 space-y-1 mb-2.5">
            <p><span className="text-slate-500">Strengths tags: </span>{inst.strengths_tags?.length ? inst.strengths_tags.join(", ") : "None"}</p>
            <p><span className="text-slate-500">Areas of improvement tags: </span>{inst.weakness_tags?.length ? inst.weakness_tags.join(", ") : "None"}</p>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs border-t border-slate-100 pt-2.5">
            <div>
              <p className="text-slate-500 mb-0.5">{pair.userA}'s own suggestion for {pair.userB}</p>
              <p className="text-slate-700 italic">"{inst.aSuggestion || "—"}"</p>
              <p className="text-slate-400">Trajectory: {TRAJECTORY_LABELS[inst.aTrajectory] || inst.aTrajectory || "—"}</p>
            </div>
            <div>
              <p className="text-slate-500 mb-0.5">{pair.userB}'s own suggestion for {pair.userA}</p>
              <p className="text-slate-700 italic">"{inst.bSuggestion || "—"}"</p>
              <p className="text-slate-400">Trajectory: {TRAJECTORY_LABELS[inst.bTrajectory] || inst.bTrajectory || "—"}</p>
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}

function IdenticalMutualFeedback({ data }) {
  const { instanceCount, pairCount, maxRepeat, pairs } = data;
  const [selectedPair, setSelectedPair] = useState(null);
  if (instanceCount === 0) {
    return <p className="text-sm text-slate-400 text-center py-8">No identical mutual feedback in this selection.</p>;
  }
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-3 gap-3">
        <StatCard label="Instances" value={instanceCount} />
        <StatCard label="Pairs" value={pairCount} />
        <StatCard label="Max Repeats" value={maxRepeat} />
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-xs">
          <thead>
            <tr className="text-left text-slate-500 border-b border-slate-100">
              <th className="py-1.5 pr-2">Pair</th>
              <th className="py-1.5 text-right">Weeks Matched</th>
            </tr>
          </thead>
          <tbody>
            {pairs.slice(0, 10).map((p, i) => (
              <tr
                key={i}
                onClick={() => setSelectedPair(p)}
                className="border-b border-slate-50 cursor-pointer hover:bg-slate-50 transition-standard"
              >
                <td className="py-1.5 pr-2 text-nav hover:underline">{p.userA} ↔ {p.userB}</td>
                <td className="py-1.5 text-right text-slate-700">{p.weeksMatched}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="text-[11px] text-slate-400 mt-1.5">Click a pair to see exactly what matched.</p>
      </div>
      {selectedPair && (
        <Modal
          title={`What Matched — ${selectedPair.userA} ↔ ${selectedPair.userB}`}
          onClose={() => setSelectedPair(null)}
          widthClass="max-w-2xl"
        >
          <IdenticalMutualFeedbackDetail pair={selectedPair} />
        </Modal>
      )}
    </div>
  );
}
