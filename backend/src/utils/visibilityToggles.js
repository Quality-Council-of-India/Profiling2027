// Master-Admin-only visibility switches for two views that show real,
// named individual performance data not meant for every audience by
// default (e.g. before a client demo) — distinct from the Analytics tab's
// 7 cards (analyticsCards.js), a separate settings group since neither of
// these lives on the Analytics tab. Unlike the Analytics cards, the
// Master Admin is NOT exempted from either: both can be hidden from
// their own account too.
//
// dashboardAttentionSignals is a plain on/off switch (`column` is the
// backing Project field). teamViewHiddenRoles is its own thing — not a
// single on/off, but which of the (up to) 5 roles that can ever see Team
// View currently have it hidden — so it's handled separately below rather
// than forced into the same { key, column: boolean } shape.
export const VISIBILITY_TOGGLES = [
  { key: "dashboardAttentionSignals", column: "dashboard_attention_signals_enabled", label: "Dashboard: Attention & Recognition Signals" },
  { key: "quadrantNames", column: "quadrant_names_enabled", label: "Quadrant Analysis: show individual names" },
];

export const VISIBILITY_TOGGLE_KEYS = VISIBILITY_TOGGLES.map((c) => c.key);

// The only roles Team View ever shows to in the first place (see
// frontend/src/utils/navItems.js getNavItems: isAnchor || isLead ||
// isAdmin) — a role outside this list has no Team View to hide.
export const TEAM_VIEW_ELIGIBLE_ROLES = ["admin", "project_lead", "casu_lead", "group_anchor", "casu_anchor"];

/** Projects a Project row down to { [toggleKey]: boolean, teamViewHiddenRoles: string[] }. */
export function pickVisibilityToggleSettings(project) {
  return {
    ...Object.fromEntries(VISIBILITY_TOGGLES.map((c) => [c.key, project[c.column]])),
    teamViewHiddenRoles: project.team_view_hidden_roles,
  };
}
