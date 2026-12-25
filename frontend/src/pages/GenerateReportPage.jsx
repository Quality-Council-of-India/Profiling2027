import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { reportsApi } from "../api/endpoints.js";
import { Card, Spinner, ErrorBanner, EmptyState, Modal } from "../components/ui.jsx";

function formatDate(iso) {
  return new Date(iso).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });
}

export default function GenerateReportPage() {
  const queryClient = useQueryClient();
  const [generateError, setGenerateError] = useState(null);
  const [justGeneratedId, setJustGeneratedId] = useState(null);
  const [previewReport, setPreviewReport] = useState(null);
  const [diffReport, setDiffReport] = useState(null);

  const reportsQuery = useQuery({
    queryKey: ["generatedReports"],
    queryFn: reportsApi.list,
  });

  const generateMutation = useMutation({
    mutationFn: () => reportsApi.generate(),
    onSuccess: (report) => {
      setGenerateError(null);
      setJustGeneratedId(report.id);
      queryClient.invalidateQueries({ queryKey: ["generatedReports"] });
    },
    onError: (err) => {
      setGenerateError(err?.response?.data?.error || "Failed to generate the report — try again.");
    },
  });

  const clearAllMutation = useMutation({
    mutationFn: () => reportsApi.removeAll(),
    onSuccess: () => {
      setJustGeneratedId(null);
      queryClient.invalidateQueries({ queryKey: ["generatedReports"] });
    },
  });

  const handleClearAll = () => {
    const count = reportsQuery.data?.reports.length ?? 0;
    if (
      window.confirm(
        `Delete all ${count} generated report version${count === 1 ? "" : "s"}? This only removes the stored versions here — it doesn't change any evaluation or score data. This can't be undone.`,
      )
    ) {
      clearAllMutation.mutate();
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-bold text-slate-900">Generate Report</h1>
        <p className="text-sm text-slate-500 mt-1">
          Auto-build a PowerPoint deck from the latest closed-week data, in the same format as the mid-cycle
          review deck.
        </p>
      </div>

      <Card className="p-5">
        <div className="flex items-start justify-between gap-4 flex-wrap">
          <div>
            <h2 className="text-sm font-semibold text-slate-800">Generate a new version</h2>
            <p className="text-xs text-slate-500 mt-1 max-w-xl">
              Covers every closed week so far. Part 1 and Part 2 (the "why we built this" and "how it works"
              sections) are reused as-is; the data-driven slides in Part 3 are rebuilt from live data.
            </p>
            <p className="text-xs text-amber-700 mt-2 max-w-xl">
              All 15 of Part 3's data slides are auto-generated from live data.
            </p>
          </div>
          <button
            type="button"
            onClick={() => generateMutation.mutate()}
            disabled={generateMutation.isPending}
            className="shrink-0 px-4 py-2 rounded-lg bg-nav text-white text-sm font-medium hover:bg-nav-dark transition-standard disabled:opacity-60 disabled:cursor-not-allowed"
          >
            {generateMutation.isPending ? "Generating…" : "Generate Report"}
          </button>
        </div>
        {generateError && (
          <div className="mt-3">
            <ErrorBanner message={generateError} />
          </div>
        )}
        {justGeneratedId && !generateMutation.isPending && (
          <p className="text-xs text-green-700 mt-3">
            Generated — preview or download it below.
          </p>
        )}
      </Card>

      <Card className="p-5">
        <div className="flex items-center justify-between gap-3 mb-3">
          <h2 className="text-sm font-semibold text-slate-800">Version history</h2>
          {reportsQuery.data?.reports.length > 0 && (
            <button
              type="button"
              onClick={handleClearAll}
              disabled={clearAllMutation.isPending}
              className="text-xs font-medium text-red-600 hover:underline disabled:opacity-60"
            >
              {clearAllMutation.isPending ? "Clearing…" : "Clear all history"}
            </button>
          )}
        </div>
        {clearAllMutation.isError && (
          <div className="mb-3">
            <ErrorBanner message="Failed to clear report history — try again." />
          </div>
        )}
        {reportsQuery.isLoading ? (
          <Spinner />
        ) : reportsQuery.isError ? (
          <ErrorBanner message="Failed to load report history" />
        ) : reportsQuery.data.reports.length === 0 ? (
          <EmptyState icon="📊" title="No reports generated yet" message="Generate your first one above." />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs text-slate-500 uppercase tracking-wide border-b border-slate-200">
                  <th className="pb-2 pr-4">Title</th>
                  <th className="pb-2 pr-4">Weeks</th>
                  <th className="pb-2 pr-4">Generated by</th>
                  <th className="pb-2 pr-4">Generated at</th>
                  <th className="pb-2"></th>
                </tr>
              </thead>
              <tbody>
                {reportsQuery.data.reports.map((r, i) => (
                  <ReportRow
                    key={r.id}
                    report={r}
                    highlighted={r.id === justGeneratedId}
                    hasEarlierVersion={i < reportsQuery.data.reports.length - 1}
                    onPreview={() => setPreviewReport(r)}
                    onDiff={() => setDiffReport(r)}
                    onDeleted={() => queryClient.invalidateQueries({ queryKey: ["generatedReports"] })}
                  />
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {previewReport && (
        <PreviewModal report={previewReport} onClose={() => setPreviewReport(null)} />
      )}
      {diffReport && (
        <DiffModal report={diffReport} onClose={() => setDiffReport(null)} />
      )}
    </div>
  );
}

function ReportRow({ report, highlighted, hasEarlierVersion, onPreview, onDiff, onDeleted }) {
  const [downloadingFormat, setDownloadingFormat] = useState(null);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState(null);

  const handleDownload = async (format) => {
    setDownloadingFormat(format);
    setError(null);
    try {
      const safeTitle = report.title.replace(/[^\w\- ]/g, "");
      await reportsApi.download(report.id, format, `${safeTitle}.${format}`);
    } catch {
      setError("Download failed");
    } finally {
      setDownloadingFormat(null);
    }
  };

  const handleDelete = async () => {
    if (!window.confirm(`Delete this version (${report.title}, generated ${formatDate(report.created_at)})? This can't be undone.`)) {
      return;
    }
    setDeleting(true);
    setError(null);
    try {
      await reportsApi.remove(report.id);
      onDeleted();
    } catch {
      setError("Delete failed");
      setDeleting(false);
    }
  };

  return (
    <tr className={`border-b border-slate-100 last:border-0 ${highlighted ? "bg-amber-50/60" : ""}`}>
      <td className="py-2.5 pr-4 text-slate-800">{report.title}</td>
      <td className="py-2.5 pr-4 text-slate-500">{report.week_ids.length} weeks</td>
      <td className="py-2.5 pr-4 text-slate-500">{report.created_by?.name || "—"}</td>
      <td className="py-2.5 pr-4 text-slate-500">{formatDate(report.created_at)}</td>
      <td className="py-2.5 text-right whitespace-nowrap">
        <button
          type="button"
          onClick={onPreview}
          className="text-xs font-medium text-nav hover:underline mr-3"
        >
          Preview
        </button>
        <button
          type="button"
          onClick={() => handleDownload("pptx")}
          disabled={downloadingFormat !== null}
          className="text-xs font-medium text-nav hover:underline disabled:opacity-60 mr-3"
        >
          {downloadingFormat === "pptx" ? "Downloading…" : "Download .pptx"}
        </button>
        <button
          type="button"
          onClick={() => handleDownload("pdf")}
          disabled={downloadingFormat !== null}
          className="text-xs font-medium text-nav hover:underline disabled:opacity-60 mr-3"
        >
          {downloadingFormat === "pdf" ? "Downloading…" : "Download PDF"}
        </button>
        <button
          type="button"
          onClick={onDiff}
          disabled={!hasEarlierVersion}
          title={hasEarlierVersion ? undefined : "No earlier version to compare against"}
          className="text-xs font-medium text-nav hover:underline disabled:opacity-40 disabled:no-underline disabled:cursor-not-allowed mr-3"
        >
          Diff
        </button>
        <button
          type="button"
          onClick={handleDelete}
          disabled={deleting}
          className="text-xs font-medium text-red-600 hover:underline disabled:opacity-60"
        >
          {deleting ? "Deleting…" : "Delete"}
        </button>
        {error && <span className="text-xs text-red-600 ml-2">{error}</span>}
      </td>
    </tr>
  );
}

function PreviewModal({ report, onClose }) {
  const [url, setUrl] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    let objectUrl = null;
    let cancelled = false;
    reportsApi
      .fetchFile(report.id, "pdf")
      .then((blob) => {
        if (cancelled) return;
        objectUrl = URL.createObjectURL(blob);
        setUrl(objectUrl);
      })
      .catch(() => {
        if (!cancelled) setError("Failed to load preview");
      });
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [report.id]);

  return (
    <Modal title={report.title} onClose={onClose} widthClass="max-w-5xl">
      <div className="h-[75vh]">
        {error ? (
          <ErrorBanner message={error} />
        ) : !url ? (
          <div className="flex items-center justify-center h-full">
            <Spinner label="Rendering preview…" />
          </div>
        ) : (
          <iframe title={`${report.title} preview`} src={url} className="w-full h-full rounded-lg border border-slate-200" />
        )}
      </div>
    </Modal>
  );
}

function DiffModal({ report, onClose }) {
  const [result, setResult] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    let cancelled = false;
    setResult(null);
    setError(null);
    reportsApi
      .diff(report.id)
      .then((data) => {
        if (!cancelled) setResult(data);
      })
      .catch(() => {
        if (!cancelled) setError("Failed to load the comparison");
      });
    return () => {
      cancelled = true;
    };
  }, [report.id]);

  return (
    <Modal title={`What changed — ${report.title}`} onClose={onClose} widthClass="max-w-2xl">
      <div className="min-h-[200px] max-h-[70vh] overflow-y-auto">
        {error ? (
          <ErrorBanner message={error} />
        ) : !result ? (
          <div className="flex items-center justify-center h-40">
            <Spinner label="Comparing versions…" />
          </div>
        ) : !result.against ? (
          <EmptyState
            icon="🆕"
            title="This is the first version"
            message="There's no earlier version of this report to compare against."
          />
        ) : result.changes.length === 0 ? (
          <EmptyState
            icon="✅"
            title="No changes"
            message={`Nothing on the data slides changed between "${result.against.title}" and this version.`}
          />
        ) : (
          <div className="space-y-4">
            <p className="text-xs text-slate-500">
              Comparing against <span className="font-medium text-slate-700">{result.against.title}</span>{" "}
              ({formatDate(result.against.created_at)})
            </p>
            {result.changes.map((group) => (
              <div key={group.slideKey}>
                <h3 className="text-xs font-semibold text-slate-800 uppercase tracking-wide mb-1.5">
                  {group.slideLabel}
                </h3>
                <ul className="space-y-1">
                  {group.changes.map((line, i) => (
                    <li key={i} className="text-sm text-slate-700 flex gap-2">
                      <span className="text-slate-400">•</span>
                      <span>{line}</span>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        )}
      </div>
    </Modal>
  );
}
