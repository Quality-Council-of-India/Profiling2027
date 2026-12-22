// Master-Admin-only visibility switches for two views that show real,
// named individual performance data not meant for every audience by
// default (e.g. before a client demo) — distinct from the Analytics tab's
// 7 cards (analyticsCards.js), a separate settings group since neither of
// these lives on the Analytics tab. `column` is the backing field on the
// Project model (see schema.prisma); `key` is the stable API/frontend
// identifier.
export const VISIBILITY_TOGGLES = [
  { key: "dashboardAttentionSignals", column: "dashboard_attention_signals_enabled", label: "Dashboard: Attention & Recognition Signals" },
  { key: "teamViewTab", column: "team_view_tab_enabled", label: "Team View tab" },
];

export const VISIBILITY_TOGGLE_KEYS = VISIBILITY_TOGGLES.map((c) => c.key);

/** Projects a Project row down to { [toggleKey]: boolean }. */
export function pickVisibilityToggleSettings(project) {
  return Object.fromEntries(VISIBILITY_TOGGLES.map((c) => [c.key, project[c.column]]));
}
