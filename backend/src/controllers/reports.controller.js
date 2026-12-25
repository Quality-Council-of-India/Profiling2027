import { z } from "zod";
import {
  listClosedWeeks,
  generateReport,
  listReports,
  downloadReport,
  getReportDiff,
  deleteReport,
  deleteAllReports,
} from "../services/reports.js";

const generateSchema = z.object({
  weekIds: z.array(z.number().int()).optional(),
});

const CONTENT_TYPES = {
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  pdf: "application/pdf",
};

function sendFile(res, filename, buffer, format) {
  res.setHeader("Content-Type", CONTENT_TYPES[format]);
  res.setHeader("Content-Disposition", `attachment; filename="${filename}.${format}"`);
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
    const report = await generateReport(req.user.project_id, req.user, weekIds);
    res.status(201).json({ report });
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
    const format = req.query.format === "pdf" ? "pdf" : "pptx";
    const result = await downloadReport(req.user.project_id, reportId, format);
    if (!result) return res.status(404).json({ error: "Report not found" });
    sendFile(res, result.report.title.replace(/[^\w\- ]/g, ""), result.buffer, result.format);
  } catch (err) {
    next(err);
  }
}

export async function diff(req, res, next) {
  try {
    const reportId = Number(req.params.id);
    const againstId = req.query.against ? Number(req.query.against) : undefined;
    const result = await getReportDiff(req.user.project_id, reportId, againstId);
    if (!result) return res.status(404).json({ error: "Report not found" });
    res.json(result);
  } catch (err) {
    next(err);
  }
}

export async function remove(req, res, next) {
  try {
    const reportId = Number(req.params.id);
    const deleted = await deleteReport(req.user.project_id, reportId);
    if (!deleted) return res.status(404).json({ error: "Report not found" });
    res.status(204).end();
  } catch (err) {
    next(err);
  }
}

export async function removeAll(req, res, next) {
  try {
    const count = await deleteAllReports(req.user.project_id);
    res.json({ deleted: count });
  } catch (err) {
    next(err);
  }
}
