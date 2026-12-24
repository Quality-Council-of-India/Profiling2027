export function Badge({ text, color }) {
  return (
    <span
      className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium whitespace-nowrap"
      style={{ background: color + "1a", color }}
    >
      {text}
    </span>
  );
}

export function Card({ children, className = "", interactive = false, ...rest }) {
  return (
    <div
      className={`bg-white rounded-xl border border-slate-200/80 shadow-[0_1px_2px_rgba(15,23,42,0.04),0_2px_8px_rgba(15,23,42,0.04)] transition-standard ${
        interactive ? "hover:shadow-[0_4px_16px_rgba(15,23,42,0.09)] hover:border-slate-300 hover:-translate-y-0.5 cursor-pointer" : ""
      } ${className}`}
      {...rest}
    >
      {children}
    </div>
  );
}

// tone drives both the left accent bar and the value color — pick the tone
// that matches what the number means, not just "is this the primary metric":
// accent = primary/self metric, info = neutral/peer metric, success = good
// news (aligned, on track), warning = needs a look, danger = a real problem.
const STAT_TONES = {
  accent: { bar: "#E07B00", text: "text-orange-600" },
  info: { bar: "#2563EB", text: "text-blue-700" },
  success: { bar: "#059669", text: "text-emerald-700" },
  warning: { bar: "#D97706", text: "text-amber-700" },
  danger: { bar: "#DC2626", text: "text-red-700" },
  neutral: { bar: "#A5C9EB", text: "text-slate-900" },
};

export function StatCard({ label, value, sub, accent = false, tone, onClick }) {
  const resolved = STAT_TONES[tone] || (accent ? STAT_TONES.accent : STAT_TONES.neutral);
  const content = (
    <>
      <div className="absolute left-0 top-0 bottom-0 w-1" style={{ background: resolved.bar }} />
      <p className="text-xs uppercase tracking-wide text-slate-500 mb-1 pl-1.5">{label}</p>
      <p className={`font-display text-2xl font-bold tabular-nums pl-1.5 ${resolved.text}`}>{value}</p>
      {sub && <p className="text-xs text-slate-400 mt-1 pl-1.5">{sub}</p>}
    </>
  );
  if (onClick) {
    return (
      <button onClick={onClick} className="w-full text-left">
        <Card interactive className="p-4 relative overflow-hidden h-full">
          {content}
        </Card>
      </button>
    );
  }
  return (
    <Card className="p-4 relative overflow-hidden">
      {content}
    </Card>
  );
}

export function Spinner({ label = "Loading…" }) {
  return (
    <div className="flex flex-col items-center justify-center gap-3 py-16 text-sm text-slate-400">
      <svg className="animate-spin h-6 w-6 text-nav/40" viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3" />
        <path className="opacity-90" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
      </svg>
      <span>{label}</span>
    </div>
  );
}

export function ErrorBanner({ message }) {
  return (
    <div className="flex items-start gap-2.5 px-4 py-3 rounded-lg border border-red-200 bg-red-50 text-sm text-red-700">
      <svg className="w-4 h-4 mt-0.5 flex-shrink-0" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
        <path
          fillRule="evenodd"
          d="M8.257 3.099c.765-1.36 2.722-1.36 3.486 0l6.28 11.18c.75 1.334-.213 2.987-1.742 2.987H3.72c-1.53 0-2.493-1.653-1.743-2.987l6.28-11.18zM11 13a1 1 0 11-2 0 1 1 0 012 0zm-1-8a1 1 0 00-1 1v3a1 1 0 002 0V6a1 1 0 00-1-1z"
          clipRule="evenodd"
        />
      </svg>
      <span>{message}</span>
    </div>
  );
}

/** Manual re-fetch for a page — e.g. after an Admin imports a new roster
 * or opens/closes a week, so other viewers don't have to wait for a
 * background refetch or full page reload to see it. */
export function RefreshButton({ onClick, isFetching = false, label = "Refresh" }) {
  return (
    <button
      onClick={onClick}
      disabled={isFetching}
      title={label}
      aria-label={label}
      className="inline-flex items-center justify-center w-8 h-8 rounded-lg border border-slate-300 text-slate-500 hover:bg-slate-50 hover:border-slate-400 hover:text-slate-700 disabled:opacity-50 transition-standard flex-shrink-0"
    >
      <svg
        className={`w-4 h-4 ${isFetching ? "animate-spin" : ""}`}
        viewBox="0 0 20 20"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M4 10a6 6 0 0110.5-4M16 10a6 6 0 01-10.5 4" />
        <path d="M14.5 2.5V6H11M5.5 17.5V14H9" />
      </svg>
    </button>
  );
}

/** Simple centered overlay modal — click the backdrop or the × to close. */
export function Modal({ title, onClose, children, widthClass = "max-w-lg" }) {
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4"
      onClick={onClose}
    >
      <div
        className={`bg-white rounded-xl shadow-xl w-full ${widthClass} max-h-[85vh] overflow-y-auto`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-100 sticky top-0 bg-white">
          <h2 className="text-sm font-semibold text-slate-800">{title}</h2>
          <button
            onClick={onClose}
            className="text-slate-400 hover:text-slate-600 transition-standard"
            aria-label="Close"
          >
            <svg className="w-5 h-5" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
              <path d="M5 5l10 10M15 5L5 15" />
            </svg>
          </button>
        </div>
        <div className="p-5">{children}</div>
      </div>
    </div>
  );
}

/** Compact on/off pill switch — e.g. the Master Admin's per-card Analytics visibility controls. */
export function ToggleSwitch({ checked, onChange, disabled = false, label }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex items-center h-5 w-9 flex-shrink-0 rounded-full transition-standard disabled:opacity-40 disabled:cursor-not-allowed ${
        checked ? "bg-emerald-600" : "bg-slate-300"
      }`}
    >
      <span
        className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-standard ${
          checked ? "translate-x-[18px]" : "translate-x-1"
        }`}
      />
    </button>
  );
}

/** Master-Admin-only on/off switch for a view that shows real, named
 * individual data — off hides it project-wide for everyone else; the
 * Master Admin keeps seeing it regardless, with this control, so it's
 * never possible to lose track of what's hidden. Same idea as the
 * Analytics tab's per-card visibility toggle, just reusable outside it. */
export function VisibilityToggle({ enabled, pending, onToggle, hiddenLabel = "Hidden" }) {
  return (
    <span className="flex items-center gap-1.5 flex-shrink-0">
      <span className={`text-[10px] font-medium uppercase tracking-wide ${enabled ? "text-emerald-600" : "text-slate-400"}`}>
        {enabled ? "Visible to all" : hiddenLabel}
      </span>
      <ToggleSwitch
        checked={enabled}
        onChange={onToggle}
        disabled={pending}
        label={enabled ? "Hide this from everyone else" : "Show this to everyone"}
      />
    </span>
  );
}

export function EmptyState({ icon = "○", title, message }) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 py-12 text-center">
      <span className="text-3xl opacity-40">{icon}</span>
      {title && <p className="text-sm font-medium text-slate-600">{title}</p>}
      {message && <p className="text-xs text-slate-400 max-w-xs">{message}</p>}
    </div>
  );
}
