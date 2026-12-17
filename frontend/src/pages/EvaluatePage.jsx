import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "../context/AuthContext.jsx";
import { evaluationsApi } from "../api/endpoints.js";
import { Card, Spinner, ErrorBanner, RefreshButton } from "../components/ui.jsx";
import {
  PARAM_FIELDS,
  STRENGTH_TAGS,
  WEAKNESS_TAGS,
  RATING_SCALE,
  TRAJECTORY_OPTIONS,
  MAX_TAGS_PER_CATEGORY,
  NOTHING_TO_ADD_SUGGESTIONS,
  NOTHING_TO_ADD_TRIGGER_WORDS,
  WEAKNESS_TAG_STARTERS,
  CONTRADICTORY_TAG_PAIRS,
  NAV,
  ACCENT,
} from "../utils/constants.js";
import { tokenizeSuggestion, isNonSubstantive } from "../utils/suggestionQuality.js";

const DEFAULT_RATINGS = Object.fromEntries(PARAM_FIELDS.map((p) => [p.key, 4]));

// Deterministic shuffle so tag order is stable within a week (everyone sees
// the same order, and re-rendering doesn't reshuffle) but differs week to
// week, to avoid the same tags always landing in the same (likely
// higher-click) position.
function seededShuffle(array, seed) {
  const result = [...array];
  let s = seed || 1;
  for (let i = result.length - 1; i > 0; i--) {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    const j = s % (i + 1);
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

export default function EvaluatePage() {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const [searchParams] = useSearchParams();

  const pendingQuery = useQuery({ queryKey: ["pending"], queryFn: evaluationsApi.pending, retry: false });

  const [evalType, setEvalType] = useState("self");
  const [selectedPeerId, setSelectedPeerId] = useState(searchParams.get("peer") || "");
  const [showCompletedPeers, setShowCompletedPeers] = useState(false);
  const [ratings, setRatings] = useState(DEFAULT_RATINGS);
  const [selectedStrengths, setSelectedStrengths] = useState([]);
  const [selectedWeaknesses, setSelectedWeaknesses] = useState([]);
  const [otherStrengthSelected, setOtherStrengthSelected] = useState(false);
  const [otherStrengthText, setOtherStrengthText] = useState("");
  const [otherWeaknessSelected, setOtherWeaknessSelected] = useState(false);
  const [otherWeaknessText, setOtherWeaknessText] = useState("");
  // "None" is an honest "there isn't one this week" answer, mutually
  // exclusive with every real tag (including "Others") — selecting it
  // clears any real selections, and selecting a real tag clears it.
  const [noneStrengthSelected, setNoneStrengthSelected] = useState(false);
  const [noneWeaknessSelected, setNoneWeaknessSelected] = useState(false);
  const [improvementSuggestion, setImprovementSuggestion] = useState("");
  const [suggestionFocused, setSuggestionFocused] = useState(false);
  const [showJunkConfirm, setShowJunkConfirm] = useState(false);
  const [showContradictionConfirm, setShowContradictionConfirm] = useState(false);
  const [trajectory, setTrajectory] = useState("");
  const [submitted, setSubmitted] = useState(false);

  useEffect(() => {
    if (searchParams.get("peer")) setEvalType("peer");
  }, [searchParams]);

  const pending = pendingQuery.data?.pending;
  const week = pendingQuery.data?.week;
  const peerOptions = useMemo(() => pending?.peers || [], [pending]);
  const pendingPeerOptions = useMemo(() => peerOptions.filter((p) => !p.done), [peerOptions]);

  // A "?peer=" link (e.g. the Dashboard's "Unlocked for correction" button)
  // can point at someone who's already done — that peer is filtered out of
  // the dropdown by default, so without this the URL pre-selects them in
  // state but the <select> shows nothing until "Show completed" is ticked.
  useEffect(() => {
    const peerId = searchParams.get("peer");
    if (!peerId || peerOptions.length === 0) return;
    const target = peerOptions.find((p) => String(p.id) === String(peerId));
    if (target?.done) setShowCompletedPeers(true);
  }, [searchParams, peerOptions]);
  // Auto-detects who still needs evaluating — the dropdown only offers
  // not-yet-done peers by default, so there's no need to hunt through
  // already-submitted names. "Show completed" is an escape hatch for
  // reviewing a submission (editable only if an Admin has unlocked it).
  const visiblePeerOptions = showCompletedPeers ? peerOptions : pendingPeerOptions;
  const selectedPeer = useMemo(
    () => peerOptions.find((p) => String(p.id) === String(selectedPeerId)),
    [peerOptions, selectedPeerId]
  );
  const isLocked = evalType === "self" ? !!pending?.selfLocked : !!selectedPeer?.locked;
  // The Trajectory question needs a prior week to compare against — Week 1
  // submissions skip it entirely and send "not_applicable" automatically.
  const needsTrajectory = !!week && week.week_number >= 2;

  // Soft, non-blocking sanity check: does the Trajectory answer being
  // entered now actually match which way the scores just moved, compared
  // to this same evaluator's own total for this same person last week?
  // Null prevTotal (no prior week, or this evaluator didn't score this
  // person last week) means there's nothing to compare against, so no
  // warning is shown either way.
  const currentTotal = PARAM_FIELDS.reduce((sum, p) => sum + ratings[p.key], 0);
  const prevTotal = evalType === "self" ? pending?.prevOwnTotalSelf ?? null : selectedPeer?.prevOwnTotal ?? null;
  const trajectoryMismatch =
    needsTrajectory && prevTotal !== null && trajectory
      ? trajectory === "improved" && currentTotal < prevTotal
        ? { direction: "lower", claim: "Improved" }
        : trajectory === "declined" && currentTotal > prevTotal
        ? { direction: "higher", claim: "Declined" }
        : null
      : null;

  const shuffledStrengthTags = useMemo(
    () => (week ? seededShuffle(STRENGTH_TAGS, week.week_number) : STRENGTH_TAGS),
    [week]
  );
  const shuffledWeaknessTags = useMemo(
    () => (week ? seededShuffle(WEAKNESS_TAGS, week.week_number + 1000) : WEAKNESS_TAGS),
    [week]
  );

  // Type-ahead suggestions for the Improvement Suggestion box — only ever
  // computed (and shown) once the user has typed something; see the render
  // below. Two sources: a sentence-starter per currently-selected Weakness
  // tag (deliberately left incomplete — see WEAKNESS_TAG_STARTERS — so
  // picking one still requires adding the specific detail the tag alone
  // doesn't have), and the fixed "nothing to add" phrases (triggered either
  // by their own text or by a short synonym like "na"/"none"/"no"). Matching
  // is a plain substring check, not "starts with", so typing a word from
  // anywhere in the tag or its starter still finds it. Tag starters are
  // pushed first and the cap is generous enough for all selected tags'
  // starters plus the "nothing to add" phrases, so one never crowds out
  // the other.
  const suggestionMatches = useMemo(() => {
    const typed = improvementSuggestion.trim().toLowerCase();
    if (!typed) return [];
    const results = [];
    for (const tag of selectedWeaknesses) {
      const starter = WEAKNESS_TAG_STARTERS[tag];
      if (starter && (starter.toLowerCase().includes(typed) || tag.toLowerCase().includes(typed))) {
        results.push(starter);
      }
    }
    const nothingTriggered =
      NOTHING_TO_ADD_TRIGGER_WORDS.some((w) => w.startsWith(typed) || typed.startsWith(w)) ||
      NOTHING_TO_ADD_SUGGESTIONS.some((p) => p.toLowerCase().includes(typed));
    if (nothingTriggered) results.push(...NOTHING_TO_ADD_SUGGESTIONS);
    return [...new Set(results)].slice(0, 8);
  }, [improvementSuggestion, selectedWeaknesses]);
  const showSuggestionDropdown = suggestionFocused && suggestionMatches.length > 0;

  const [showMismatchConfirm, setShowMismatchConfirm] = useState(false);
  const [pendingEvaluateeId, setPendingEvaluateeId] = useState(null);

  const toggleTag = (tag, list, setter, clearNone) => {
    if (list.includes(tag)) {
      setter(list.filter((t) => t !== tag));
    } else if (list.length < MAX_TAGS_PER_CATEGORY) {
      setter([...list, tag]);
      clearNone(false);
    }
  };

  function toggleOtherStrength() {
    const turningOn = !otherStrengthSelected;
    setOtherStrengthSelected(turningOn);
    if (turningOn) setNoneStrengthSelected(false);
  }

  function toggleOtherWeakness() {
    const turningOn = !otherWeaknessSelected;
    setOtherWeaknessSelected(turningOn);
    if (turningOn) setNoneWeaknessSelected(false);
  }

  function toggleNoneStrength() {
    const turningOn = !noneStrengthSelected;
    setNoneStrengthSelected(turningOn);
    if (turningOn) {
      setSelectedStrengths([]);
      setOtherStrengthSelected(false);
      setOtherStrengthText("");
    }
  }

  function toggleNoneWeakness() {
    const turningOn = !noneWeaknessSelected;
    setNoneWeaknessSelected(turningOn);
    if (turningOn) {
      setSelectedWeaknesses([]);
      setOtherWeaknessSelected(false);
      setOtherWeaknessText("");
    }
  }

  const submitMutation = useMutation({
    mutationFn: (payload) => evaluationsApi.submit(payload),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["pending"] });
      queryClient.invalidateQueries({ queryKey: ["score"] });
      setSubmitted(true);
    },
  });

  function resetForm() {
    setSubmitted(false);
    setRatings(DEFAULT_RATINGS);
    setSelectedStrengths([]);
    setSelectedWeaknesses([]);
    setOtherStrengthSelected(false);
    setOtherStrengthText("");
    setOtherWeaknessSelected(false);
    setOtherWeaknessText("");
    setNoneStrengthSelected(false);
    setNoneWeaknessSelected(false);
    setImprovementSuggestion("");
    setTrajectory("");
  }

  // Every question on this form is mandatory — the 7 ratings always carry a
  // default value so they can never be truly blank, but these subjective
  // questions can, so submission is blocked with a pop-up naming exactly
  // what's still missing rather than letting a partial answer through.
  function getMissingFields() {
    const missing = [];
    if (selectedStrengths.length === 0 && !otherStrengthSelected && !noneStrengthSelected) missing.push("At least one Strength tag (or None)");
    if (otherStrengthSelected && !otherStrengthText.trim()) missing.push("The \"Others\" strength detail");
    if (selectedWeaknesses.length === 0 && !otherWeaknessSelected && !noneWeaknessSelected) missing.push("At least one Area of Improvement tag (or None)");
    if (otherWeaknessSelected && !otherWeaknessText.trim()) missing.push("The \"Others\" area of improvement detail");
    if (!improvementSuggestion.trim()) missing.push("The improvement suggestion");
    if (needsTrajectory && !trajectory) missing.push("The trajectory question (compared to last week)");
    return missing;
  }

  // Overrides exist because a resolution action (picking a canned phrase,
  // removing a contradictory tag) submits in the same synchronous call that
  // also calls the matching setState — React hasn't committed that update
  // yet, so reading selectedStrengths/selectedWeaknesses/improvementSuggestion
  // here would still see the stale, pre-fix value without them.
  function buildPayload(evaluateeId, { suggestionOverride, strengthsOverride, weaknessesOverride } = {}) {
    const strengths = strengthsOverride ?? selectedStrengths;
    const weaknesses = weaknessesOverride ?? selectedWeaknesses;
    return {
      week_id: week.id,
      evaluatee_id: evaluateeId,
      eval_type: evalType,
      ...ratings,
      strengths_tags: noneStrengthSelected ? ["None"] : otherStrengthSelected ? [...strengths, "Others"] : strengths,
      weakness_tags: noneWeaknessSelected ? ["None"] : otherWeaknessSelected ? [...weaknesses, "Others"] : weaknesses,
      strengths_other_text: otherStrengthSelected ? otherStrengthText.trim() : undefined,
      weakness_other_text: otherWeaknessSelected ? otherWeaknessText.trim() : undefined,
      improvement_suggestion: (suggestionOverride ?? improvementSuggestion) || null,
      trajectory: needsTrajectory ? trajectory : "not_applicable",
    };
  }

  // A suggestion needs a resolution (not a straight submit) in two cases:
  // it's non-substantive (see NOTHING_TO_ADD_SUGGESTIONS/isNonSubstantive —
  // "na", ".", "-", gibberish, etc.), or it's one of the WEAKNESS_TAG_STARTERS
  // submitted bare, with no detail added after it (the words in a starter
  // read as real content, e.g. "excel"/"skills", so isNonSubstantive alone
  // doesn't catch this). Either way, the fix is the same: offer the honest
  // "nothing to add" phrases as one-click replacements, or send the person
  // back to the textarea — never let the raw junk/incomplete text through,
  // since that's exactly what kept showing up in the Data Quality flags.
  const matchesBareStarter = Object.values(WEAKNESS_TAG_STARTERS).some(
    (starter) => improvementSuggestion.trim() === starter.trim()
  );
  const junkReason = matchesBareStarter
    ? "incomplete-starter"
    : isNonSubstantive(tokenizeSuggestion(improvementSuggestion))
      ? "nonsubstantive"
      : null;

  // A strength tag and a weakness tag that describe the same thing from
  // opposite directions (see CONTRADICTORY_TAG_PAIRS) is the single biggest
  // Data Quality flag in real submissions — catching it here, before
  // submit, is cheaper for everyone than finding it later in that review
  // queue. "None" always clears the other side's real tags (see
  // toggleNoneStrength/toggleNoneWeakness), so this can never fire against
  // a "None" selection.
  const contradictoryPair =
    CONTRADICTORY_TAG_PAIRS.find(([s, w]) => selectedStrengths.includes(s) && selectedWeaknesses.includes(w)) || null;

  function proceedPastJunkCheck(evaluateeId, overrides) {
    if (trajectoryMismatch) {
      setPendingEvaluateeId(evaluateeId);
      setShowMismatchConfirm(true);
      return;
    }
    submitMutation.mutate(buildPayload(evaluateeId, overrides));
  }

  function handleSubmit() {
    if (!week) return;
    const evaluateeId = evalType === "self" ? user.id : Number(selectedPeerId);
    if (evalType === "peer" && !evaluateeId) return;

    const missing = getMissingFields();
    if (missing.length > 0) {
      window.alert(`Please complete the following before submitting:\n\n${missing.map((m) => `• ${m}`).join("\n")}`);
      return;
    }

    if (contradictoryPair) {
      setPendingEvaluateeId(evaluateeId);
      setShowContradictionConfirm(true);
      return;
    }

    if (junkReason) {
      setPendingEvaluateeId(evaluateeId);
      setShowJunkConfirm(true);
      return;
    }

    proceedPastJunkCheck(evaluateeId);
  }

  // Picking one of the canned phrases both fixes the submission and keeps
  // the textarea in sync, so if the person goes back it shows what was
  // actually sent rather than their original "na"/"-" scrawl.
  function chooseCannedSuggestion(phrase) {
    setImprovementSuggestion(phrase);
    setShowJunkConfirm(false);
    proceedPastJunkCheck(pendingEvaluateeId, { suggestionOverride: phrase });
  }

  // Resolving the contradiction can leave a category with nothing selected
  // (e.g. it was the person's only weakness tag) — re-check the required
  // fields with the tag already removed before moving on, same message
  // handleSubmit would show for any other missing field.
  function resolveContradiction(side) {
    if (!contradictoryPair) return;
    const [strengthTag, weaknessTag] = contradictoryPair;
    const newStrengths = side === "strength" ? selectedStrengths.filter((t) => t !== strengthTag) : selectedStrengths;
    const newWeaknesses = side === "weakness" ? selectedWeaknesses.filter((t) => t !== weaknessTag) : selectedWeaknesses;
    if (side === "strength") setSelectedStrengths(newStrengths);
    else setSelectedWeaknesses(newWeaknesses);
    setShowContradictionConfirm(false);

    const missingAfter = [];
    if (newStrengths.length === 0 && !otherStrengthSelected && !noneStrengthSelected) missingAfter.push("At least one Strength tag (or None)");
    if (newWeaknesses.length === 0 && !otherWeaknessSelected && !noneWeaknessSelected) missingAfter.push("At least one Area of Improvement tag (or None)");
    if (missingAfter.length > 0) {
      window.alert(`Removing that tag leaves this incomplete:\n\n${missingAfter.map((m) => `• ${m}`).join("\n")}\n\nPlease pick at least one more, then submit again.`);
      return;
    }

    if (junkReason) {
      setShowJunkConfirm(true);
      return;
    }
    proceedPastJunkCheck(pendingEvaluateeId, {
      strengthsOverride: newStrengths,
      weaknessesOverride: newWeaknesses,
    });
  }

  function confirmMismatchAndSubmit() {
    setShowMismatchConfirm(false);
    submitMutation.mutate(buildPayload(pendingEvaluateeId));
  }

  if (pendingQuery.isLoading) return <Spinner />;
  if (pendingQuery.isError) {
    return <ErrorBanner message="No week is currently open for submissions." />;
  }

  if (submitted) {
    return (
      <div className="flex items-center justify-center min-h-96">
        <Card className="p-8 text-center max-w-md animate-[fadeIn_0.2s_ease]">
          <div className="w-16 h-16 rounded-full bg-green-100 flex items-center justify-center mx-auto mb-4">
            <svg className="w-8 h-8 text-green-600" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M4 10.5l4 4L16 6" />
            </svg>
          </div>
          <h2 className="text-lg font-bold text-slate-900 mb-2">Evaluation Submitted</h2>
          <p className="text-sm text-slate-500 mb-5">
            Your {evalType === "self" ? "self-evaluation" : "peer evaluation"} for {week.label} has been recorded. Scores have been recomputed.
          </p>
          <button
            onClick={resetForm}
            className="px-4 py-2 rounded-lg text-white text-sm font-medium transition-standard hover:shadow-md"
            style={{ background: NAV }}
          >
            Submit Another
          </button>
        </Card>
      </div>
    );
  }

  return (
    <div className="space-y-6 max-w-3xl">
      <div className="flex items-center gap-2">
        <div>
          <h1 className="text-xl font-bold text-slate-900">Weekly Evaluation</h1>
          <p className="text-sm text-slate-500">
            {week.label} · {evalType === "self" ? "Self-Evaluation" : "Peer Evaluation"}
          </p>
        </div>
        <RefreshButton
          onClick={() => queryClient.invalidateQueries({ queryKey: ["pending"] })}
          isFetching={pendingQuery.isFetching}
          label="Refresh pending evaluations"
        />
      </div>

      <div className="inline-flex p-1 rounded-xl bg-slate-100 gap-1">
        <button
          onClick={() => setEvalType("self")}
          className={`px-4 py-2 rounded-lg text-sm font-medium transition-standard ${
            evalType === "self" ? "text-white shadow-sm" : "text-slate-600 hover:text-slate-900"
          }`}
          style={evalType === "self" ? { background: NAV } : {}}
        >
          Self-Evaluation {pending.selfLocked ? "🔒" : pending.selfDone ? "✓" : ""}
        </button>
        <button
          onClick={() => setEvalType("peer")}
          className={`px-4 py-2 rounded-lg text-sm font-medium transition-standard ${
            evalType === "peer" ? "text-white shadow-sm" : "text-slate-600 hover:text-slate-900"
          }`}
          style={evalType === "peer" ? { background: NAV } : {}}
        >
          Peer Evaluation
        </button>
      </div>

      {evalType === "peer" && (
        <Card className="p-4">
          <div className="flex items-center justify-between mb-2">
            <label className="block text-xs font-medium text-slate-600 uppercase tracking-wide">Select Peer</label>
            {peerOptions.length > pendingPeerOptions.length && (
              <label className="flex items-center gap-1.5 text-xs text-slate-500 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={showCompletedPeers}
                  onChange={(e) => setShowCompletedPeers(e.target.checked)}
                  className="rounded"
                />
                Show already-evaluated peers
              </label>
            )}
          </div>
          {pendingPeerOptions.length === 0 && !showCompletedPeers ? (
            <p className="text-sm text-green-700 bg-green-50 border border-green-100 rounded-lg px-3 py-2">
              ✓ You've evaluated everyone mapped to you this week.
            </p>
          ) : (
            <select
              value={selectedPeerId}
              onChange={(e) => setSelectedPeerId(e.target.value)}
              className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-accent/30 focus:border-accent transition-standard"
            >
              <option value="">— Select a peer —</option>
              {visiblePeerOptions.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} {p.locked ? "(submitted — locked)" : p.done ? "(unlocked for correction)" : ""}
                </option>
              ))}
            </select>
          )}
        </Card>
      )}

      {isLocked ? (
        <Card className="p-8 text-center">
          <div className="w-12 h-12 rounded-full bg-slate-100 flex items-center justify-center mx-auto mb-3 text-2xl">
            🔒
          </div>
          <h2 className="text-sm font-semibold text-slate-800 mb-1">
            {evalType === "self" ? "Your self-evaluation" : `Your evaluation for ${selectedPeer?.name}`} is locked
          </h2>
          <p className="text-sm text-slate-500 max-w-sm mx-auto">
            It's already been submitted for {week.label}. Ask an Admin to unlock it from the Raw Data Browser if you need to make a correction.
          </p>
        </Card>
      ) : (
        <>
      <Card className="p-5">
        <h2 className="text-sm font-semibold text-slate-800 mb-1">Part I — Quantitative Parameters</h2>
        <p className="text-xs text-slate-400 mb-4">Rate each parameter on a scale of 1 to 7. Use the anchor labels to guide your rating.</p>
        <div className="space-y-5">
          {PARAM_FIELDS.map((p) => (
            <div key={p.key}>
              <div className="flex justify-between items-baseline mb-1.5">
                <span className="text-sm font-medium text-slate-800">{p.label}</span>
                <span className="text-lg font-bold" style={{ color: NAV }}>{ratings[p.key]}</span>
              </div>
              <p className="text-xs text-slate-400 mb-2">{p.desc}</p>
              <div className="grid grid-cols-7 gap-1">
                {RATING_SCALE.map(({ value: v, label }) => (
                  <button
                    key={v}
                    onClick={() => setRatings({ ...ratings, [p.key]: v })}
                    className={`flex flex-col items-center gap-0.5 py-1.5 rounded-lg text-sm font-medium border-2 transition-standard ${
                      ratings[p.key] === v
                        ? "text-white border-transparent shadow-sm scale-105"
                        : "text-slate-600 border-slate-200 hover:border-slate-400 hover:bg-slate-50"
                    }`}
                    style={ratings[p.key] === v ? { background: NAV, borderColor: NAV } : {}}
                  >
                    <span>{v}</span>
                    <span className={`text-[9px] leading-tight ${ratings[p.key] === v ? "text-white/80" : "text-slate-400"}`}>
                      {label}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
      </Card>

      <Card className="p-5">
        <h2 className="text-sm font-semibold text-slate-800 mb-1">Part II — Subjective Parameters</h2>

        <div className="mt-4">
          <p className="text-sm font-medium text-slate-700 mb-2">
            Strengths{" "}
            <span className="text-xs text-slate-400">
              (select 1-{MAX_TAGS_PER_CATEGORY}) · {selectedStrengths.length}/{MAX_TAGS_PER_CATEGORY} selected
            </span>
          </p>
          <p className="text-xs text-slate-400 mb-2">
            Choose the most distinguishing strengths — or None if there isn't one to call out this week. Required.
          </p>
          <div className="flex flex-wrap gap-1.5">
            <button
              onClick={toggleNoneStrength}
              className={`px-2.5 py-1.5 rounded-md text-xs transition-standard border ${
                noneStrengthSelected
                  ? "bg-slate-200 border-slate-400 text-slate-700 font-medium"
                  : "border-slate-200 text-slate-600 hover:border-slate-400 hover:bg-slate-50"
              }`}
            >
              {noneStrengthSelected ? "✓ " : ""}None
            </button>
            {shuffledStrengthTags.map((tag) => {
              const selected = selectedStrengths.includes(tag);
              const disabled = !selected && selectedStrengths.length >= MAX_TAGS_PER_CATEGORY;
              return (
                <button
                  key={tag}
                  onClick={() => toggleTag(tag, selectedStrengths, setSelectedStrengths, setNoneStrengthSelected)}
                  disabled={disabled}
                  className={`px-2.5 py-1.5 rounded-md text-xs transition-standard border ${
                    selected
                      ? "bg-green-50 border-green-400 text-green-700 font-medium"
                      : disabled
                      ? "border-slate-100 text-slate-300 cursor-not-allowed"
                      : "border-slate-200 text-slate-600 hover:border-slate-400 hover:bg-slate-50"
                  }`}
                >
                  {selected ? "✓ " : ""}{tag}
                </button>
              );
            })}
            <button
              onClick={toggleOtherStrength}
              className={`px-2.5 py-1.5 rounded-md text-xs transition-standard border ${
                otherStrengthSelected
                  ? "bg-green-50 border-green-400 text-green-700 font-medium"
                  : "border-slate-200 text-slate-600 hover:border-slate-400 hover:bg-slate-50"
              }`}
            >
              {otherStrengthSelected ? "✓ " : ""}Others
            </button>
          </div>
          {otherStrengthSelected && (
            <input
              type="text"
              value={otherStrengthText}
              onChange={(e) => setOtherStrengthText(e.target.value)}
              maxLength={200}
              placeholder="Describe this strength…"
              className="mt-2 w-full px-3 py-2 border border-slate-300 rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-accent/30 focus:border-accent transition-standard"
            />
          )}
        </div>

        <div className="mt-5">
          <p className="text-sm font-medium text-slate-700 mb-2">
            Areas of Improvement{" "}
            <span className="text-xs text-slate-400">
              (select 1-{MAX_TAGS_PER_CATEGORY}) · {selectedWeaknesses.length}/{MAX_TAGS_PER_CATEGORY} selected
            </span>
          </p>
          <p className="text-xs text-slate-400 mb-2">
            Choose the most pressing improvement areas — or None if there isn't one this week. Required.
          </p>
          <div className="flex flex-wrap gap-1.5">
            <button
              onClick={toggleNoneWeakness}
              className={`px-2.5 py-1.5 rounded-md text-xs transition-standard border ${
                noneWeaknessSelected
                  ? "bg-slate-200 border-slate-400 text-slate-700 font-medium"
                  : "border-slate-200 text-slate-600 hover:border-slate-400 hover:bg-slate-50"
              }`}
            >
              {noneWeaknessSelected ? "✓ " : ""}None
            </button>
            {shuffledWeaknessTags.map((tag) => {
              const selected = selectedWeaknesses.includes(tag);
              const disabled = !selected && selectedWeaknesses.length >= MAX_TAGS_PER_CATEGORY;
              return (
                <button
                  key={tag}
                  onClick={() => toggleTag(tag, selectedWeaknesses, setSelectedWeaknesses, setNoneWeaknessSelected)}
                  disabled={disabled}
                  className={`px-2.5 py-1.5 rounded-md text-xs transition-standard border ${
                    selected
                      ? "bg-red-50 border-red-300 text-red-700 font-medium"
                      : disabled
                      ? "border-slate-100 text-slate-300 cursor-not-allowed"
                      : "border-slate-200 text-slate-600 hover:border-slate-400 hover:bg-slate-50"
                  }`}
                >
                  {selected ? "✓ " : ""}{tag}
                </button>
              );
            })}
            <button
              onClick={toggleOtherWeakness}
              className={`px-2.5 py-1.5 rounded-md text-xs transition-standard border ${
                otherWeaknessSelected
                  ? "bg-red-50 border-red-300 text-red-700 font-medium"
                  : "border-slate-200 text-slate-600 hover:border-slate-400 hover:bg-slate-50"
              }`}
            >
              {otherWeaknessSelected ? "✓ " : ""}Others
            </button>
          </div>
          {otherWeaknessSelected && (
            <input
              type="text"
              value={otherWeaknessText}
              onChange={(e) => setOtherWeaknessText(e.target.value)}
              maxLength={200}
              placeholder="Describe this area of improvement…"
              className="mt-2 w-full px-3 py-2 border border-slate-300 rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-accent/30 focus:border-accent transition-standard"
            />
          )}
        </div>

        <div className="mt-5">
          <p className="text-sm font-medium text-slate-700 mb-2">
            What is the single most impactful action {evalType === "self" ? "you" : "this person"} could take to improve?
          </p>
          <p className="text-xs text-slate-400 mb-2">Required. One concrete, specific suggestion.</p>
          <div className="relative">
            <textarea
              rows={2}
              value={improvementSuggestion}
              onChange={(e) => setImprovementSuggestion(e.target.value)}
              onFocus={() => setSuggestionFocused(true)}
              onBlur={() => setTimeout(() => setSuggestionFocused(false), 150)}
              placeholder="Share one concrete, specific suggestion..."
              className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-accent/30 focus:border-accent transition-standard resize-none"
            />
            {showSuggestionDropdown && (
              <div className="absolute z-10 left-0 right-0 mt-1 bg-white border border-slate-200 rounded-lg shadow-md overflow-hidden">
                {suggestionMatches.map((text) => (
                  <button
                    key={text}
                    type="button"
                    onMouseDown={(e) => {
                      e.preventDefault();
                      setImprovementSuggestion(text);
                      setSuggestionFocused(false);
                    }}
                    className="block w-full text-left px-3 py-2 text-xs text-slate-700 hover:bg-slate-50 border-b border-slate-100 last:border-b-0 transition-standard"
                  >
                    {text}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>

        {needsTrajectory && (
          <div className="mt-5">
            <p className="text-sm font-medium text-slate-700 mb-2">
              Compared to last week, has {evalType === "self" ? "your" : "this person's"} overall performance:
            </p>
            <div className="flex flex-wrap gap-2">
              {TRAJECTORY_OPTIONS.map(({ value: v, label }) => (
                <button
                  key={v}
                  onClick={() => setTrajectory(v)}
                  className={`px-3 py-2 rounded-lg text-sm font-medium border-2 transition-standard ${
                    trajectory === v
                      ? "text-white border-transparent shadow-sm"
                      : "text-slate-600 border-slate-200 hover:border-slate-400"
                  }`}
                  style={trajectory === v ? { background: NAV, borderColor: NAV } : {}}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
        )}
      </Card>

      {submitMutation.isError && (
        <ErrorBanner message={submitMutation.error?.response?.data?.error || "Submission failed"} />
      )}

      <button
        onClick={handleSubmit}
        disabled={submitMutation.isPending || (evalType === "peer" && !selectedPeerId)}
        className="px-6 py-2.5 rounded-lg text-white font-medium text-sm disabled:opacity-50 transition-standard hover:shadow-md flex items-center gap-2"
        style={{ background: ACCENT }}
      >
        {submitMutation.isPending && (
          <svg className="animate-spin h-3.5 w-3.5" viewBox="0 0 24 24" fill="none">
            <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3" />
            <path className="opacity-90" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
          </svg>
        )}
        {submitMutation.isPending ? "Submitting…" : "Submit Evaluation"}
      </button>

      {showContradictionConfirm && contradictoryPair && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <Card className="max-w-sm w-full p-6 text-center animate-[fadeIn_0.15s_ease]">
            <div className="w-12 h-12 rounded-full bg-amber-100 flex items-center justify-center mx-auto mb-3 text-2xl">
              ⚠️
            </div>
            <h2 className="text-sm font-semibold text-slate-800 mb-2">These tags look contradictory</h2>
            <p className="text-sm text-slate-600 mb-5">
              You marked <strong>"{contradictoryPair[0]}"</strong> as a strength, but also flagged{" "}
              <strong>"{contradictoryPair[1]}"</strong> as an area of improvement — these describe the same thing
              from opposite directions. Remove one to continue:
            </p>
            <div className="flex flex-col gap-2">
              <button
                onClick={() => resolveContradiction("strength")}
                className="px-4 py-2 rounded-lg text-sm font-medium border border-slate-300 text-slate-700 hover:bg-slate-50 transition-standard"
              >
                Remove from Strengths
              </button>
              <button
                onClick={() => resolveContradiction("weakness")}
                className="px-4 py-2 rounded-lg text-sm font-medium border border-slate-300 text-slate-700 hover:bg-slate-50 transition-standard"
              >
                Remove from Areas of Improvement
              </button>
            </div>
          </Card>
        </div>
      )}

      {showJunkConfirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <Card className="max-w-sm w-full p-6 text-center animate-[fadeIn_0.15s_ease]">
            <div className="w-12 h-12 rounded-full bg-amber-100 flex items-center justify-center mx-auto mb-3 text-2xl">
              ⚠️
            </div>
            {junkReason === "incomplete-starter" ? (
              <>
                <h2 className="text-sm font-semibold text-slate-800 mb-2">That doesn't look finished</h2>
                <p className="text-sm text-slate-600 mb-4">
                  You started from a suggested opening but didn't add the specific detail after it. Go back and
                  finish the thought, or pick one of these if there's genuinely nothing to flag this week:
                </p>
              </>
            ) : (
              <>
                <h2 className="text-sm font-semibold text-slate-800 mb-2">Not much detail in that suggestion</h2>
                <p className="text-sm text-slate-600 mb-4">
                  This doesn't read like a specific, actionable suggestion. If there's genuinely nothing to flag
                  this week, pick one below — or go back and describe it:
                </p>
              </>
            )}
            <div className="text-left mb-4 border border-slate-200 rounded-lg overflow-hidden">
              {NOTHING_TO_ADD_SUGGESTIONS.map((text) => (
                <button
                  key={text}
                  type="button"
                  onClick={() => chooseCannedSuggestion(text)}
                  className="block w-full text-left px-3 py-2 text-xs text-slate-700 hover:bg-slate-50 border-b border-slate-100 last:border-b-0 transition-standard"
                >
                  {text}
                </button>
              ))}
            </div>
            <button
              onClick={() => setShowJunkConfirm(false)}
              className="px-4 py-2 rounded-lg text-sm font-medium border border-slate-300 text-slate-600 hover:bg-slate-50 transition-standard"
            >
              {junkReason === "incomplete-starter" ? "Let me add detail" : "Let me write something specific"}
            </button>
          </Card>
        </div>
      )}

      {showMismatchConfirm && trajectoryMismatch && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <Card className="max-w-sm w-full p-6 text-center animate-[fadeIn_0.15s_ease]">
            <div className="w-12 h-12 rounded-full bg-amber-100 flex items-center justify-center mx-auto mb-3 text-2xl">
              ⚠️
            </div>
            <h2 className="text-sm font-semibold text-slate-800 mb-2">Double-check the trajectory answer</h2>
            <p className="text-sm text-slate-600 mb-5">
              {evalType === "self" ? "Your" : "Their"} scores are {trajectoryMismatch.direction} than last week (
              {prevTotal} → {currentTotal}), but you marked <strong>{trajectoryMismatch.claim}</strong>. Are you sure
              this is correct?
            </p>
            <div className="flex gap-2 justify-center">
              <button
                onClick={() => setShowMismatchConfirm(false)}
                className="px-4 py-2 rounded-lg text-sm font-medium border border-slate-300 text-slate-600 hover:bg-slate-50 transition-standard"
              >
                Go back
              </button>
              <button
                onClick={confirmMismatchAndSubmit}
                className="px-4 py-2 rounded-lg text-sm font-medium text-white transition-standard hover:shadow-md"
                style={{ background: ACCENT }}
              >
                Yes, submit anyway
              </button>
            </div>
          </Card>
        </div>
      )}
        </>
      )}
    </div>
  );
}
