import { z } from "zod";
import {
  listClosedWeeks,
  generateReport,
  listReports,
  downloadReport,
} from "../services/reports.js";

const generateSchema = z.object({
  weekIds: z.array(z.number().int()).optional(),
});

function sendPptx(res, filename, buffer) {
  res.setHeader(
    "Content-Type",
    "application/vnd.openxmlformats-officedocument.presentationml.presentation"
  );
  res.setHeader("Content-Disposition", `attachment; filename="${filename}.pptx"`);
  res.end(buffer);
}

export async function generate(req, res, next) {
  try {
    const body = generateSchema.parse(req.body ?? {});
    let weekIds = body.weekIds;
    if (!weekIds || weekIds.length === 0) {
      const closedWeeks = await listClosedWeeks(req.user.project_id);
      weekIds = closedWeeks.map((w) => w.id);
    }
    if (weekIds.length === 0) {
      return res.status(400).json({ error: "No closed weeks yet to build a report from" });
    }
    const { report, pptxBuffer } = await generateReport(req.user.project_id, req.user, weekIds);
    sendPptx(res, report.title.replace(/[^\w\- ]/g, ""), pptxBuffer);
  } catch (err) {
    if (err.name === "ZodError") return res.status(400).json({ error: "Invalid week selection" });
    if (err.statusCode) return res.status(err.statusCode).json({ error: err.message });
    next(err);
  }
}

export async function list(req, res, next) {
  try {
    const reports = await listReports(req.user.project_id);
    res.json({ reports });
  } catch (err) {
    next(err);
  }
}

export async function download(req, res, next) {
  try {
    const reportId = Number(req.params.id);
    const result = await downloadReport(req.user.project_id, reportId);
    if (!result) return res.status(404).json({ error: "Report not found" });
    sendPptx(res, result.report.title.replace(/[^\w\- ]/g, ""), result.pptxBuffer);
  } catch (err) {
    next(err);
  }
}
