// Bridges the JS-computed report spec to the Python/python-pptx renderer.
// Spawns a child process per request and pipes the spec in via stdin / the
// finished .pptx back out via stdout — nothing is ever written to disk or
// kept between requests, matching every other export in this app (see
// controllers/export.controller.js): generated on demand, streamed, done.

import { spawn } from "child_process";
import path from "path";
import os from "os";
import fs from "fs/promises";
import crypto from "crypto";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT_PATH = path.join(__dirname, "..", "..", "scripts", "build_report.py");
const PDF_CONVERT_TIMEOUT_MS = 60_000;

/** Runs the Python renderer with `spec`, resolving to the generated .pptx as a Buffer. */
export function renderReportPptx(spec) {
  return new Promise((resolve, reject) => {
    const child = spawn("python3", [SCRIPT_PATH], { stdio: ["pipe", "pipe", "pipe"] });
    const stdoutChunks = [];
    const stderrChunks = [];

    child.stdout.on("data", (chunk) => stdoutChunks.push(chunk));
    child.stderr.on("data", (chunk) => stderrChunks.push(chunk));

    child.on("error", (err) => reject(new Error(`Failed to start report renderer: ${err.message}`)));

    child.on("close", (code) => {
      if (code !== 0) {
        reject(new Error(`Report renderer exited with code ${code}: ${Buffer.concat(stderrChunks).toString("utf-8")}`));
        return;
      }
      resolve(Buffer.concat(stdoutChunks));
    });

    child.stdin.write(JSON.stringify(spec));
    child.stdin.end();
  });
}

/**
 * Converts a .pptx buffer to PDF via headless LibreOffice. Unlike the pptx
 * render above, `soffice --convert-to` only reads/writes real files (no
 * stdin/stdout mode), so this writes to a throwaway temp directory and
 * reads the result back — still generated on demand, nothing kept between
 * requests, matching the rest of this module.
 *
 * Each call gets its own `-env:UserInstallation` profile directory:
 * concurrent headless LibreOffice invocations sharing one user profile can
 * collide on its lock file and fail, so every request needs an isolated one.
 */
export async function convertPptxToPdf(pptxBuffer) {
  const workDir = path.join(os.tmpdir(), `report-pdf-${crypto.randomUUID()}`);
  const profileDir = path.join(workDir, "lo-profile");
  const pptxPath = path.join(workDir, "report.pptx");
  await fs.mkdir(profileDir, { recursive: true });
  await fs.writeFile(pptxPath, pptxBuffer);

  try {
    await new Promise((resolve, reject) => {
      const child = spawn("soffice", [
        "--headless",
        "--norestore",
        `-env:UserInstallation=file://${profileDir}`,
        "--convert-to", "pdf",
        "--outdir", workDir,
        pptxPath,
      ]);
      const stderrChunks = [];
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        child.kill("SIGKILL");
      }, PDF_CONVERT_TIMEOUT_MS);

      child.stderr.on("data", (chunk) => stderrChunks.push(chunk));
      child.on("error", (err) => {
        clearTimeout(timer);
        reject(new Error(`Failed to start PDF converter: ${err.message}`));
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        if (timedOut) {
          reject(new Error("PDF conversion timed out"));
        } else if (code !== 0) {
          reject(new Error(`PDF conversion exited with code ${code}: ${Buffer.concat(stderrChunks).toString("utf-8")}`));
        } else {
          resolve();
        }
      });
    });

    return await fs.readFile(path.join(workDir, "report.pdf"));
  } finally {
    await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}
