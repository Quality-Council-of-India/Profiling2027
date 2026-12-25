import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { dataQualityApi, weeksApi } from "../api/endpoints.js";
import { Card, Spinner, ErrorBanner, EmptyState, Badge, RefreshButton } from "../components/ui.jsx";
import { ROLE_LABELS, ROLE_COLORS, PARAM_FIELDS, TRAJECTORY_LABELS, FIELDS } from "../utils/constants.js";
import { FlagIcon } from "../components/icons.jsx";

const SIGNAL_LABELS = {
  flatScore: "Flat score (1-5) across all parameters",
  contradictoryPair: "Contradictory tags",
  mismatch: "Extreme score + opposite trajectory",
  identicalMutualFeedback: "Identical mutual feedback",
  junkSuggestion: "Non-substantive suggestion",
};

const ROLE_OPTIONS = Object.entries(ROLE_LABELS).filter(([k]) => k !== "admin");

const SIGNAL_OPTIONS = [
  { value: "", label: "Any signal" },
  { value: "flatScore", label: "Flat score (1-5) across all parameters" },
  { value: "contradictoryPair", label: "Contradictory tags" },
  { value: "mismatch", label: "Extreme score + opposite trajectory" },
  { value: "identicalMutualFeedback", label: "Identical mutual feedback" },
];

const DEFAULT_FILTERS = { weekId: "", evalType: "peer", name: "", role: "", field: "", signal: "" };

export default function DataQualityPage() {
  const queryClient = useQueryClient();
  const [filters, setFilters] = useState(DEFAULT_FILTERS);
  const [nameInput, setNameInput] = useState("");
  const [expandedId, setExpandedId] = useState(null);

  const weeksQuery = useQuery({ queryKey: ["weeks"], queryFn: weeksApi.list });
  const flagsQuery = useQuery({
    queryKey: ["dataQualityFlags", filters],
    queryFn: () => dataQualityApi.flags(filters),
  });

  function setFilter(key, value) {
    setFilters((f) => ({ ...f, [key]: value }));
  }

  function applyName(e) {
    e.preventDefault();
    setFilter("name", nameInput.trim());
  }

  const hasActiveFilters =
    filters.weekId || filters.evalType !== "peer" || filters.name || filters.role || filters.field || filters.signal;

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-2">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-bold text-slate-900">
            <FlagIcon className="text-accent" width="22" height="22" />
            Data Quality
          </h1>
          <p className="text-sm text-slate-500">
            Evaluation submissions with internal signs of being low-effort or self-contradictory — a review list,
            not proof of anything wrong. Nothing here is auto-corrected or excluded from scoring.
          </p>
        </div>
        <RefreshButton
          onClick={() => queryClient.invalidateQueries({ queryKey: ["dataQualityFlags"] })}
          isFetching={flagsQuery.isFetching}
          label="Refresh Data Quality"
        />
      </div>

      <CalcGuide />

      <div className="flex flex-wrap items-end gap-3">
        <div>
          <label htmlFor="dq-week-filter" className="block text-[11px] font-medium text-slate-500 mb-1">Week</label>
          <select
            id="dq-week-filter"
            value={filters.weekId}
            onChange={(e) => setFilter("weekId", e.target.value)}
            className="px-3 py-1.5 border border-slate-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-accent/30 focus:border-accent transition-standard"
          >
            <option value="">All weeks</option>
            {(weeksQuery.data || [])
              .filter((w) => w.status !== "upcoming")
              .map((w) => (
                <option key={w.id} value={w.id}>{w.label}</option>
              ))}
          </select>
        </div>

        <div>
          <label htmlFor="dq-type-filter" className="block text-[11px] font-medium text-slate-500 mb-1">Evaluation type</label>
          <select
            id="dq-type-filter"
            value={filters.evalType}
            onChange={(e) => setFilter("evalType", e.target.value)}
            className="px-3 py-1.5 border border-slate-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-accent/30 focus:border-accent transition-standard"
          >
            <option value="peer">Peer evaluations</option>
            <option value="self">Self evaluations</option>
          </select>
        </div>

        <div>
          <label htmlFor="dq-role-filter" className="block text-[11px] font-medium text-slate-500 mb-1">Role</label>
          <select
            id="dq-role-filter"
            value={filters.role}
            onChange={(e) => setFilter("role", e.target.value)}
            className="px-3 py-1.5 border border-slate-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-accent/30 focus:border-accent transition-standard"
          >
            <option value="">Any role</option>
            {ROLE_OPTIONS.map(([k, label]) => (
              <option key={k} value={k}>{label}</option>
            ))}
          </select>
        </div>

        <div>
          <label htmlFor="dq-field-filter" className="block text-[11px] font-medium text-slate-500 mb-1">Field</label>
          <select
            id="dq-field-filter"
            value={filters.field}
            onChange={(e) => setFilter("field", e.target.value)}
            className="px-3 py-1.5 border border-slate-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-accent/30 focus:border-accent transition-standard"
          >
            <option value="">Any field</option>
            {FIELDS.map((f) => (
              <option key={f} value={f}>{f}</option>
            ))}
          </select>
        </div>

        <div>
          <label htmlFor="dq-signal-filter" className="block text-[11px] font-medium text-slate-500 mb-1">Signal</label>
          <select
            id="dq-signal-filter"
            value={filters.signal}
            onChange={(e) => setFilter("signal", e.target.value)}
            className="px-3 py-1.5 border border-slate-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-accent/30 focus:border-accent transition-standard"
          >
            {SIGNAL_OPTIONS.map((s) => (
              <option key={s.value} value={s.value}>{s.label}</option>
            ))}
          </select>
        </div>

        <form onSubmit={applyName} className="flex items-end gap-1.5">
          <div>
            <label htmlFor="dq-name-filter" className="block text-[11px] font-medium text-slate-500 mb-1">Name</label>
            <input
              id="dq-name-filter"
              type="text"
              value={nameInput}
              onChange={(e) => setNameInput(e.target.value)}
              placeholder="Evaluator or evaluatee…"
              className="px-3 py-1.5 border border-slate-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-accent/30 focus:border-accent transition-standard w-44"
            />
          </div>
          <button
            type="submit"
            className="px-3 py-1.5 rounded-lg text-xs font-medium border border-slate-300 text-slate-600 hover:bg-slate-50 transition-standard"
          >
            Search
          </button>
        </form>

        {hasActiveFilters && (
          <button
            onClick={() => {
              setFilters(DEFAULT_FILTERS);
              setNameInput("");
            }}
            className="px-3 py-1.5 rounded-lg text-xs font-medium text-slate-500 hover:text-slate-700 transition-standard"
          >
            Clear filters
          </button>
        )}
      </div>

      <Card className="p-5">
        {flagsQuery.isLoading ? (
          <Spinner />
        ) : flagsQuery.isError ? (
          <ErrorBanner
            message={
              flagsQuery.error?.response?.status === 403
                ? "You don't have access to Data Quality — ask your Master Admin to grant it."
                : "Failed to load Data Quality flags"
            }
          />
        ) : flagsQuery.data.flagged.length === 0 ? (
          <EmptyState
            icon="✓"
            title="Nothing flagged"
            message={`Checked ${flagsQuery.data.totalSubmissionsChecked} evaluation${
              flagsQuery.data.totalSubmissionsChecked === 1 ? "" : "s"
            } matching these filters — none tripped a data-quality signal.`}
          />
        ) : (
          <>
            <p className="text-xs text-slate-500 mb-4">
              {flagsQuery.data.flagged.length} of {flagsQuery.data.totalSubmissionsChecked} evaluations flagged —
              sorted by how many signals fired, most recent first within each.
            </p>
            <div className="space-y-3">
              {flagsQuery.data.flagged.map((f) => (
                <FlagRow key={f.id} f={f} expanded={expandedId === f.id} onToggle={() => setExpandedId(expandedId === f.id ? null : f.id)} />
              ))}
            </div>
          </>
        )}
      </Card>
    </div>
  );
}

function PersonBadge({ user }) {
  if (!user) return <span className="text-slate-400">—</span>;
  return (
    <span className="inline-flex items-center gap-1.5">
      <span className="font-medium text-slate-800">{user.name}</span>
      <Badge text={ROLE_LABELS[user.role] || user.role} color={ROLE_COLORS[user.role] || "#6B7280"} />
      {user.field && <span className="text-[11px] text-slate-400">{user.field}</span>}
    </span>
  );
}

function FlagRow({ f, expanded, onToggle }) {
  const [showConverse, setShowConverse] = useState(false);
  const activeSignals = Object.entries(f.signals).filter(([, v]) => v);
  return (
    <div className="border border-slate-200 rounded-lg p-3">
      <button onClick={onToggle} className="w-full text-left">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-1.5 flex-wrap text-sm">
            {f.eval_type === "self" ? (
              <>
                <span className="text-slate-400 text-xs">Self:</span>
                <PersonBadge user={f.evaluatee} />
              </>
            ) : (
              <>
                <PersonBadge user={f.evaluator} />
                <span className="text-slate-400">→</span>
                <PersonBadge user={f.evaluatee} />
              </>
            )}
          </div>
          <span className="text-xs text-slate-400 whitespace-nowrap">
            {f.week?.label} · Total {f.total}/49 · {TRAJECTORY_LABELS[f.trajectory] || f.trajectory}
          </span>
        </div>
        <div className="flex flex-wrap gap-1.5 mt-2">
          {activeSignals.map(([key]) => (
            <span
              key={key}
              className={`px-1.5 py-0.5 rounded text-[10px] font-medium ${
                key === "junkSuggestion" ? "bg-slate-100 text-slate-500" : "bg-red-50 text-red-700 border border-red-100"
              }`}
            >
              {SIGNAL_LABELS[key]}
              {key === "contradictoryPair" && f.signals.contradictoryPair
                ? `: "${f.signals.contradictoryPair[0]}" vs "${f.signals.contradictoryPair[1]}"`
                : ""}
            </span>
          ))}
        </div>
      </button>

      {expanded && (
        <div className="mt-3 pt-3 border-t border-slate-100 space-y-2.5 text-xs">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-x-4 gap-y-1">
            {PARAM_FIELDS.map((p) => (
              <div key={p.key} className="flex justify-between gap-2">
                <span className="text-slate-400">{p.label}</span>
                <span
                  className={`font-medium tabular-nums ${f.scores[p.key] <= 2 ? "text-red-600" : "text-slate-700"}`}
                >
                  {f.scores[p.key]}
                </span>
              </div>
            ))}
          </div>
          <div>
            <span className="text-slate-400">Strengths: </span>
            {f.strengths_tags.length ? f.strengths_tags.join(", ") : <span className="text-slate-300">none</span>}
          </div>
          <div>
            <span className="text-slate-400">Areas of improvement: </span>
            {f.weakness_tags.length ? f.weakness_tags.join(", ") : <span className="text-slate-300">none</span>}
          </div>
          <div>
            <span className="text-slate-400">Improvement suggestion: </span>
            <span className="italic">"{f.improvement_suggestion || "—"}"</span>
          </div>
          <div className="text-slate-400">Submitted {new Date(f.submitted_at).toLocaleString()}</div>
          {f.converse && (
            <div className="pt-1">
              <button
                onClick={(e) => { e.stopPropagation(); setShowConverse((v) => !v); }}
                className="text-nav font-medium hover:underline"
              >
                {showConverse ? "Hide" : "Show"} the converse evaluation ({f.evaluatee.name} → {f.evaluator.name})
              </button>
              {showConverse && (
                <div className="mt-2 pt-2.5 border-t border-dashed border-slate-200 space-y-2.5">
                  <div className="flex items-center gap-1.5 text-sm">
                    <PersonBadge user={f.evaluatee} />
                    <span className="text-slate-400">→</span>
                    <PersonBadge user={f.evaluator} />
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-x-4 gap-y-1">
                    {PARAM_FIELDS.map((p) => (
                      <div key={p.key} className="flex justify-between gap-2">
                        <span className="text-slate-400">{p.label}</span>
                        <span className="font-medium tabular-nums text-slate-700">{f.converse.scores[p.key]}</span>
                      </div>
                    ))}
                  </div>
                  <div>
                    <span className="text-slate-400">Strengths: </span>
                    {f.converse.strengths_tags.length ? f.converse.strengths_tags.join(", ") : <span className="text-slate-300">none</span>}
                  </div>
                  <div>
                    <span className="text-slate-400">Areas of improvement: </span>
                    {f.converse.weakness_tags.length ? f.converse.weakness_tags.join(", ") : <span className="text-slate-300">none</span>}
                  </div>
                  <div>
                    <span className="text-slate-400">Improvement suggestion: </span>
                    <span className="italic">"{f.converse.improvement_suggestion || "—"}"</span>
                  </div>
                  <div className="text-slate-400">
                    Trajectory: {TRAJECTORY_LABELS[f.converse.trajectory] || f.converse.trajectory} · Submitted{" "}
                    {new Date(f.converse.submitted_at).toLocaleString()}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function CalcGuide() {
  const [show, setShow] = useState(false);
  return (
    <div>
      <button onClick={() => setShow((v) => !v)} className="text-xs font-medium text-nav hover:text-accent transition-standard">
        {show ? "Hide guide" : "How is this calculated?"}
      </button>
      {show && (
        <div className="mt-2 text-xs text-slate-600 bg-blue-50 border border-blue-100 rounded-lg p-3 space-y-1.5">
          <p>
            An evaluation is flagged when at least one of 4 "strong" signals fires: all 7 quantitative parameters
            given the same value AND that value is 5 or below (a flat score anywhere from the floor up through
            5 — a flat 6 or 7 is excluded, since that's just an ordinary way to say "excellent across the board"
            and is far too common, about 36% of real submissions, to mean anything by itself); a strength tag and
            a weakness tag selected together that describe the exact same underlying thing from opposite
            directions (e.g. "Manages work efficiently and consistently meets deadlines" and "Needs to improve
            time management and meet deadlines" in the same submission); an extreme total score (≤10 or ≥46 out
            of 49) paired with a trajectory claim in the opposite direction ("Improved" at the floor, or
            "Declined" at the ceiling); or, for peer evaluations only, "Identical Mutual Feedback" — the same
            week's reverse evaluation (the person being evaluated evaluating back) matching on all 7 scores and
            both full tag sets. These signals are generic to any evaluation — switch "Evaluation type" above
            to check Self-Evaluations the same way (identical mutual feedback doesn't apply there, since a
            self-evaluation has no "other direction" to compare against).
          </p>
          <p>
            A non-substantive improvement suggestion ("Kk", "Nothing", "-") never triggers a flag on its own — it's
            far too common on its own (roughly 46% of all real submissions) to mean anything by itself, since
            plenty of people genuinely have nothing critical to add. It's only shown as corroborating context once
            one of the 4 strong signals above has already fired.
          </p>
          <p>
            This is a review list, calibrated against this project's real data: flat scores (1-5) account for about
            16% of submissions, contradictory tag pairs about 4.6%, the extreme-score/trajectory mismatch about
            0.2%, and identical mutual feedback a handful of real pairs each cycle — together flagging roughly a
            fifth of all peer evaluations, broad enough to catch genuine cases without being unreviewable. Nothing
            here is auto-corrected, hidden, or excluded from anyone's score.
          </p>
        </div>
      )}
    </div>
  );
}
