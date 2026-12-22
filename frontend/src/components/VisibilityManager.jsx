import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { adminApi } from "../api/endpoints.js";
import { Card, Spinner, ErrorBanner, ToggleSwitch } from "./ui.jsx";
import { ROLE_LABELS } from "../utils/constants.js";

// The only roles Team View ever shows to in the first place (see
// frontend/src/utils/navItems.js getNavItems) — a role outside this list
// has no Team View to hide, so it isn't offered a switch here.
const TEAM_VIEW_ROLES = ["admin", "project_lead", "casu_lead", "group_anchor", "casu_anchor"];

/**
 * Master-Admin-only: hides the Dashboard's Attention & Recognition Signals
 * card and/or Team View from specific roles — meant for views that name
 * real individuals' performance data, before an audience (e.g. a client
 * demo) who shouldn't see them, without touching any underlying data.
 *
 * Deliberately lives here in Admin Panel, not only as an inline toggle on
 * the Dashboard/Team View page itself: the Master Admin can hide Team
 * View from their OWN role too, and Admin Panel is the one place that's
 * never itself subject to either of these switches, so it's always
 * reachable to turn things back on regardless of what's currently hidden.
 */
export default function VisibilityManager() {
  const queryClient = useQueryClient();
  const settingsQuery = useQuery({ queryKey: ["visibilitySettings"], queryFn: adminApi.visibilitySettings });
  const settings = settingsQuery.data || {};
  const hiddenRoles = settings.teamViewHiddenRoles || [];
  const signalsEnabled = settings.dashboardAttentionSignals !== false;
  const quadrantNamesEnabled = settings.quadrantNames !== false;

  const mutation = useMutation({
    mutationFn: (patch) => adminApi.setVisibilitySettings(patch),
    onSuccess: (updated) => queryClient.setQueryData(["visibilitySettings"], updated),
  });

  const toggleRole = (role) => {
    const next = hiddenRoles.includes(role) ? hiddenRoles.filter((r) => r !== role) : [...hiddenRoles, role];
    mutation.mutate({ teamViewHiddenRoles: next });
  };

  if (settingsQuery.isLoading) return <Card className="p-5"><Spinner /></Card>;
  if (settingsQuery.isError) return <Card className="p-5"><ErrorBanner message="Failed to load visibility settings" /></Card>;

  return (
    <Card className="p-5">
      <h2 className="text-sm font-semibold text-slate-800 mb-1">Panel Visibility</h2>
      <p className="text-xs text-slate-500 mb-4">
        Hide views that name real individuals' performance data — e.g. before a client demo. This never deletes or
        excludes any data from scoring, and can always be turned back on from here.
      </p>

      <div className="flex items-center justify-between gap-3 py-2 border-b border-slate-100">
        <div>
          <p className="text-sm text-slate-700">Dashboard: Attention &amp; Recognition Signals</p>
          <p className="text-xs text-slate-400">Hides it for every Admin, including you.</p>
        </div>
        <ToggleSwitch
          checked={signalsEnabled}
          onChange={() => mutation.mutate({ dashboardAttentionSignals: !signalsEnabled })}
          disabled={mutation.isPending}
          label={signalsEnabled ? "Hide Attention & Recognition Signals" : "Show Attention & Recognition Signals"}
        />
      </div>

      <div className="flex items-center justify-between gap-3 py-2 border-b border-slate-100">
        <div>
          <p className="text-sm text-slate-700">Quadrant Analysis: individual names</p>
          <p className="text-xs text-slate-400">Off swaps real names for "Team Member 1, 2, …" — dots, counts, and the chart itself stay visible.</p>
        </div>
        <ToggleSwitch
          checked={quadrantNamesEnabled}
          onChange={() => mutation.mutate({ quadrantNames: !quadrantNamesEnabled })}
          disabled={mutation.isPending}
          label={quadrantNamesEnabled ? "Hide names on Quadrant Analysis" : "Show names on Quadrant Analysis"}
        />
      </div>

      <div className="pt-3">
        <p className="text-sm text-slate-700 mb-0.5">Team View tab</p>
        <p className="text-xs text-slate-400 mb-2">Choose which roles currently see it — including your own.</p>
        <div className="flex flex-wrap gap-x-5 gap-y-2">
          {TEAM_VIEW_ROLES.map((role) => {
            const visible = !hiddenRoles.includes(role);
            return (
              <label key={role} className="flex items-center gap-2 text-sm text-slate-700 cursor-pointer">
                <ToggleSwitch
                  checked={visible}
                  onChange={() => toggleRole(role)}
                  disabled={mutation.isPending}
                  label={visible ? `Hide Team View from ${ROLE_LABELS[role]}` : `Show Team View to ${ROLE_LABELS[role]}`}
                />
                {ROLE_LABELS[role]}
              </label>
            );
          })}
        </div>
      </div>
    </Card>
  );
}
