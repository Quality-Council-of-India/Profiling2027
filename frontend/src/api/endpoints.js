import { api } from "./client.js";

export const authApi = {
  login: (email, password) => api.post("/auth/login", { email, password }).then((r) => r.data),
  requestReset: (email) => api.post("/auth/reset-password", { email }).then((r) => r.data),
  confirmReset: (token, newPassword) =>
    api.post("/auth/reset-password/confirm", { token, newPassword }).then((r) => r.data),
};

export const usersApi = {
  me: () => api.get("/users/me").then((r) => r.data.user),
  myPeers: () => api.get("/users/me/peers").then((r) => r.data),
};

export const ticketsApi = {
  create: (payload) => api.post("/tickets", payload).then((r) => r.data),
  mine: () => api.get("/tickets/mine").then((r) => r.data.tickets),
  listAll: (status) => api.get("/tickets", { params: status ? { status } : {} }).then((r) => r.data.tickets),
  respond: (id, payload) => api.patch(`/tickets/${id}`, payload).then((r) => r.data),
};

export const notificationsApi = {
  list: () => api.get("/notifications").then((r) => r.data.notifications),
  unreadCount: () => api.get("/notifications/unread-count").then((r) => r.data.count),
  markRead: (id) => api.patch(`/notifications/${id}/read`).then((r) => r.data),
  markAllRead: () => api.patch("/notifications/read-all").then((r) => r.data),
};

export const weeksApi = {
  list: () => api.get("/weeks").then((r) => r.data.weeks),
  status: (weekId) => api.get(`/weeks/${weekId}/status`).then((r) => r.data),
};

export const evaluationsApi = {
  submit: (payload) => api.post("/evaluations", payload).then((r) => r.data),
  pending: () => api.get("/evaluations/pending").then((r) => r.data),
};

export const scoresApi = {
  userWeek: (userId, weekId) => api.get(`/scores/${userId}/${weekId}`).then((r) => r.data),
  trend: (userId) => api.get(`/scores/${userId}/trend`).then((r) => r.data),
  selfEvalHistory: (userId) => api.get(`/scores/${userId}/self-eval-trend`).then((r) => r.data.history),
  team: (weekId) => api.get(`/scores/team/${weekId}`).then((r) => r.data),
};

export const complianceApi = {
  get: (weekId) => api.get(`/compliance/${weekId}`).then((r) => r.data),
  remind: (weekId) => api.post(`/compliance/${weekId}/remind`).then((r) => r.data),
};

// Appends &field=... when a field filter is set — used by the Team-Wide
// Analytics cards that support narrowing to one field (SAPA Distribution,
// Quadrant, Per-Parameter Alignment, Team Strengths, Focus Suggestions).
function fieldParam(field) {
  return field ? `&field=${encodeURIComponent(field)}` : "";
}

export const analyticsApi = {
  // All of these take one-or-more week IDs — a single week for that week's
  // numbers, several (including "Cumulative") for an all-time combined view.
  heatmap: (weekIds) => api.get(`/analytics/heatmap?weeks=${weekIds.join(",")}`).then((r) => r.data),
  sapa: (weekIds, field) => api.get(`/analytics/sapa?weeks=${weekIds.join(",")}${fieldParam(field)}`).then((r) => r.data),
  quadrant: (weekIds, field) => api.get(`/analytics/quadrant?weeks=${weekIds.join(",")}${fieldParam(field)}`).then((r) => r.data),
  parameterAlignment: (weekIds, field) =>
    api.get(`/analytics/parameter-alignment?weeks=${weekIds.join(",")}${fieldParam(field)}`).then((r) => r.data),
  parameterAlignmentTrend: (weekIds, field) =>
    api.get(`/analytics/parameter-alignment-trend?weeks=${weekIds.join(",")}${fieldParam(field)}`).then((r) => r.data),
  teamTags: (weekIds, field) => api.get(`/analytics/team-tags?weeks=${weekIds.join(",")}${fieldParam(field)}`).then((r) => r.data),
  teamTagTrend: (weekIds, field) =>
    api.get(`/analytics/team-tag-trend?weeks=${weekIds.join(",")}${fieldParam(field)}`).then((r) => r.data),
  teamFocusSuggestions: (weekIds, field) =>
    api.get(`/analytics/team-focus-suggestions?weeks=${weekIds.join(",")}${fieldParam(field)}`).then((r) => r.data),
  teamTrajectory: (weekIds) => api.get(`/analytics/team-trajectory?weeks=${weekIds.join(",")}`).then((r) => r.data),
  rankings: (weekIds) => api.get(`/analytics/rankings?weeks=${weekIds.join(",")}`).then((r) => r.data),
  fieldStandings: (weekIds) => api.get(`/analytics/field-standings?weeks=${weekIds.join(",")}`).then((r) => r.data),
  fieldMembers: (weekIds, field) =>
    api.get(`/analytics/field-members?weeks=${weekIds.join(",")}&field=${encodeURIComponent(field)}`).then((r) => r.data),
  hallOfRecognition: () => api.get("/analytics/hall-of-recognition").then((r) => r.data),
  peerTrend: (userId) => api.get(`/analytics/peer-trend/${userId}`).then((r) => r.data),
  dashboardSignals: (asOfWeekId) =>
    api.get(`/analytics/dashboard-signals${asOfWeekId ? `?asOf=${asOfWeekId}` : ""}`).then((r) => r.data),
  cardSettings: () => api.get("/analytics/card-settings").then((r) => r.data.settings),
  recognitionCelebration: () => api.get("/analytics/recognition-celebration").then((r) => r.data.celebration),
  individualTraits: (weekIds, field) =>
    api.get(`/analytics/individual-traits?weeks=${weekIds.join(",")}${fieldParam(field)}`).then((r) => r.data),
  casuFeedback: (weekIds) => api.get(`/analytics/casu-feedback?weeks=${weekIds.join(",")}`).then((r) => r.data),
  recoveryAfterDip: (weekIds) => api.get(`/analytics/recovery-after-dip?weeks=${weekIds.join(",")}`).then((r) => r.data),
  completionTrend: (weekIds) => api.get(`/analytics/completion-trend?weeks=${weekIds.join(",")}`).then((r) => r.data),
  identicalMutualFeedback: (weekIds) =>
    api.get(`/analytics/identical-mutual-feedback?weeks=${weekIds.join(",")}`).then((r) => r.data),
};

export const dataQualityApi = {
  flags: (filters = {}) => {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(filters)) {
      if (value) params.set(key, value);
    }
    const qs = params.toString();
    return api.get(`/data-quality/flags${qs ? `?${qs}` : ""}`).then((r) => r.data);
  },
};

export const adminApi = {
  createWeek: () => api.post("/admin/weeks", {}).then((r) => r.data),
  impersonateUser: (userId) => api.post(`/admin/impersonate-user/${userId}`).then((r) => r.data),
  unlockEvaluation: (id) => api.patch(`/admin/evaluations/${id}/unlock`).then((r) => r.data),
  openWeek: (weekId, dates) => api.post(`/admin/weeks/${weekId}/open`, dates || {}).then((r) => r.data),
  closeWeek: (weekId) => api.post(`/admin/weeks/${weekId}/close`).then((r) => r.data),
  unlockAllForWeek: (weekId) => api.post(`/admin/weeks/${weekId}/unlock-all`).then((r) => r.data),
  importRoster: (file) => {
    const form = new FormData();
    form.append("roster", file);
    return api
      .post("/admin/roster/import", form, { headers: { "Content-Type": "multipart/form-data" } })
      .then((r) => r.data);
  },
  listUsers: () => api.get("/admin/users").then((r) => r.data.users),
  setUserActive: (userId, is_active) =>
    api.patch(`/admin/users/${userId}/active`, { is_active }).then((r) => r.data),
  setUserField: (userId, field) => api.patch(`/admin/users/${userId}/field`, { field }).then((r) => r.data),
  setAdminPermissions: (userId, permissions) =>
    api.patch(`/admin/admins/${userId}/permissions`, permissions).then((r) => r.data),
  setDataQualityAccess: (userId, can_view_data_quality) =>
    api.patch(`/admin/users/${userId}/data-quality-access`, { can_view_data_quality }).then((r) => r.data),
  setAnalyticsCardSettings: (settings) =>
    api.patch("/admin/analytics-card-settings", settings).then((r) => r.data.settings),
  visibilitySettings: () => api.get("/admin/visibility-settings").then((r) => r.data.settings),
  setVisibilitySettings: (settings) =>
    api.patch("/admin/visibility-settings", settings).then((r) => r.data.settings),
  sendBroadcastEmail: (payload) => api.post("/admin/broadcast-email", payload).then((r) => r.data),
  listEmailBroadcasts: () => api.get("/admin/broadcast-email").then((r) => r.data.broadcasts),
  setUserPassword: (userId, password) =>
    api.patch(`/admin/users/${userId}/password`, { password }).then((r) => r.data),
  uploadUserPhoto: (userId, blob) => {
    const form = new FormData();
    form.append("photo", blob, "photo.jpg");
    return api
      .patch(`/admin/users/${userId}/photo`, form, { headers: { "Content-Type": "multipart/form-data" } })
      .then((r) => r.data);
  },
  sendUserPasswordReset: (userId) => api.post(`/admin/users/${userId}/send-reset`).then((r) => r.data),
  previewLoginCredentialsRecipients: () => api.get("/admin/users/send-credentials-all/preview").then((r) => r.data.users),
  sendLoginCredentialsToAll: () => api.post("/admin/users/send-credentials-all").then((r) => r.data),
  rawTables: () => api.get("/admin/data").then((r) => r.data.tables),
  rawTable: (table, { page = 1, pageSize = 50, weekId, search, locked } = {}) =>
    api
      .get(`/admin/data/${table}`, {
        params: {
          page,
          pageSize,
          ...(weekId ? { weekId } : {}),
          ...(search ? { search } : {}),
          ...(locked !== undefined && locked !== "" ? { locked } : {}),
        },
      })
      .then((r) => r.data),
};

// Export endpoints require the JWT, so a plain <a href> can't be used —
// fetch as a blob (auth header attached by the interceptor) and trigger
// a client-side download.
export async function downloadExport(path, filename) {
  const res = await api.get(path, { responseType: "blob" });
  const url = URL.createObjectURL(res.data);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

export const reportsApi = {
  list: () => api.get("/reports").then((r) => r.data),
  // Returns the new report's metadata (id, title, facts, ...) — it's
  // deliberately not rendered to a file yet; Preview/Download do that,
  // format-aware, via fetchFile below.
  generate: (weekIds) =>
    api.post("/reports/generate", weekIds ? { weekIds } : {}).then((r) => r.data.report),
  // Returns the raw blob (format: "pptx" | "pdf") — the caller decides what
  // to do with it: hand it to downloadBlob to save as a file, or build an
  // object URL from it to preview inline (e.g. in an <iframe>).
  fetchFile: (id, format = "pptx") =>
    api.get(`/reports/${id}/download?format=${format}`, { responseType: "blob" }).then((r) => r.data),
  // Diffs against the chronologically previous version by default; pass
  // againstId to compare against a specific other one instead.
  diff: (id, againstId) =>
    api.get(`/reports/${id}/diff${againstId ? `?against=${againstId}` : ""}`).then((r) => r.data),
  download: async (id, format, filename) => {
    const blob = await reportsApi.fetchFile(id, format);
    downloadBlob(blob, filename);
  },
  remove: (id) => api.delete(`/reports/${id}`),
  removeAll: () => api.delete("/reports").then((r) => r.data),
};
