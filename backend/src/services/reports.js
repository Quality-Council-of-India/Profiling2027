import { prisma } from "../utils/prisma.js";
import { buildReportSpec } from "./reportNarrative.js";
import { renderReportPptx } from "./reportBuilder.js";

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
 * Generates a new report: computes the spec from live data, renders it to
 * a .pptx via the Python engine, and stores a frozen record of what was
 * generated (the full spec, for an exact future re-download, plus a small
 * `facts` subset for the version-history list) — see schema.prisma's
 * GeneratedReport model for why both are kept.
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
  const pptxBuffer = await renderReportPptx(spec);

  const report = await prisma.generatedReport.create({
    data: {
      project_id: projectId,
      created_by_id: user.id,
      title: spec.title,
      week_ids: resolvedWeekIds,
      spec,
      facts: spec.facts,
    },
  });

  return { report, pptxBuffer };
}

export async function listReports(projectId) {
  const reports = await prisma.generatedReport.findMany({
    where: { project_id: projectId },
    orderBy: { created_at: "desc" },
    select: {
      id: true,
      title: true,
      week_ids: true,
      facts: true,
      created_at: true,
      created_by: { select: { name: true } },
    },
  });
  return reports;
}

export async function getReportSpec(projectId, reportId) {
  const report = await prisma.generatedReport.findFirst({
    where: { id: reportId, project_id: projectId },
  });
  return report;
}

/** Re-renders a past version's .pptx from its frozen spec — never recomputed, so a version always matches exactly what was first generated. */
export async function downloadReport(projectId, reportId) {
  const report = await getReportSpec(projectId, reportId);
  if (!report) return null;
  const pptxBuffer = await renderReportPptx(report.spec);
  return { report, pptxBuffer };
}
