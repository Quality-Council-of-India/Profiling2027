import { prisma } from "../utils/prisma.js";
import { buildReportSpec } from "./reportNarrative.js";
import { renderReportPptx, convertPptxToPdf } from "./reportBuilder.js";
import { diffReportFacts } from "./reportDiff.js";

const REPORT_SUMMARY_SELECT = {
  id: true,
  title: true,
  week_ids: true,
  facts: true,
  created_at: true,
  created_by: { select: { name: true } },
};

/** Every closed week for this project, oldest first — the default range when a report isn't given an explicit one. */
export async function listClosedWeeks(projectId) {
  return prisma.week.findMany({
    where: { project_id: projectId, status: "closed" },
    orderBy: { week_number: "asc" },
  });
}

function weekRangeLabel(weeks) {
  if (weeks.length === 0) return "no closed weeks";
  const nums = weeks.map((w) => w.week_number).sort((a, b) => a - b);
  const first = nums[0];
  const last = nums[nums.length - 1];
  return first === last ? `Week ${first}` : `Weeks ${first}-${last}`;
}

/**
 * Generates a new report: computes the spec from live data and stores a
 * frozen record of it (the full spec, so a later Preview/Download always
 * re-renders exactly what was first generated, immune to any later data
 * correction, plus a small `facts` subset for the version-history list —
 * see schema.prisma's GeneratedReport model for why both are kept).
 *
 * Deliberately does NOT render a .pptx/PDF here — rendering (and, for PDF,
 * the extra LibreOffice conversion step) is deferred to Preview/Download,
 * so generating a version stays fast and a version that's never opened
 * never pays that cost.
 */
export async function generateReport(projectId, user, weekIds) {
  const weeks = await prisma.week.findMany({
    where: { id: { in: weekIds }, project_id: projectId, status: "closed" },
    orderBy: { week_number: "asc" },
  });
  if (weeks.length === 0) {
    const err = new Error("No matching closed weeks found for this project");
    err.statusCode = 404;
    throw err;
  }
  const resolvedWeekIds = weeks.map((w) => w.id);
  const label = weekRangeLabel(weeks);

  const spec = await buildReportSpec(projectId, resolvedWeekIds, label);

  const report = await prisma.generatedReport.create({
    data: {
      project_id: projectId,
      created_by_id: user.id,
      title: spec.title,
      week_ids: resolvedWeekIds,
      spec,
      facts: spec.facts,
    },
    select: REPORT_SUMMARY_SELECT,
  });

  return report;
}

export async function listReports(projectId) {
  const reports = await prisma.generatedReport.findMany({
    where: { project_id: projectId },
    orderBy: { created_at: "desc" },
    select: REPORT_SUMMARY_SELECT,
  });
  return reports;
}

/** Deletes a single report version. Returns false if it didn't exist (already deleted, or not this project's). */
export async function deleteReport(projectId, reportId) {
  const result = await prisma.generatedReport.deleteMany({
    where: { id: reportId, project_id: projectId },
  });
  return result.count > 0;
}

/** Clears every report version for this project — e.g. to start a clean version history after a methodology fix. Returns how many were removed. */
export async function deleteAllReports(projectId) {
  const result = await prisma.generatedReport.deleteMany({
    where: { project_id: projectId },
  });
  return result.count;
}

export async function getReportSpec(projectId, reportId) {
  const report = await prisma.generatedReport.findFirst({
    where: { id: reportId, project_id: projectId },
  });
  return report;
}

/**
 * Re-renders a past version's file from its frozen spec — never
 * recomputed, so a version always matches exactly what was first
 * generated. `format` is "pptx" (default) or "pdf", the latter adding a
 * LibreOffice conversion pass on top of the same .pptx bytes.
 */
export async function downloadReport(projectId, reportId, format = "pptx") {
  const report = await getReportSpec(projectId, reportId);
  if (!report) return null;
  const pptxBuffer = await renderReportPptx(report.spec);
  if (format === "pdf") {
    const pdfBuffer = await convertPptxToPdf(pptxBuffer);
    return { report, buffer: pdfBuffer, format: "pdf" };
  }
  return { report, buffer: pptxBuffer, format: "pptx" };
}

/**
 * Diffs one version's `facts` snapshot against another's — by default the
 * chronologically previous version for this project (the common "what
 * changed since last time" case), or an explicit `againstId` if given.
 * Returns null changes (with `against: null`) when there's no earlier
 * version to compare against, e.g. the very first report ever generated.
 */
export async function getReportDiff(projectId, reportId, againstId) {
  const report = await prisma.generatedReport.findFirst({
    where: { id: reportId, project_id: projectId },
    select: REPORT_SUMMARY_SELECT,
  });
  if (!report) return null;

  const against = againstId
    ? await prisma.generatedReport.findFirst({ where: { id: againstId, project_id: projectId }, select: REPORT_SUMMARY_SELECT })
    : await prisma.generatedReport.findFirst({
        where: { project_id: projectId, created_at: { lt: report.created_at } },
        orderBy: { created_at: "desc" },
        select: REPORT_SUMMARY_SELECT,
      });

  if (!against) {
    return { report, against: null, changes: [] };
  }

  const changes = diffReportFacts(against.facts, report.facts);
  return { report, against, changes };
}
