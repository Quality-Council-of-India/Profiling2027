// Bridges the JS-computed report spec to the Python/python-pptx renderer.
// Spawns a child process per request and pipes the spec in via stdin / the
// finished .pptx back out via stdout — nothing is ever written to disk or
// kept between requests, matching every other export in this app (see
// controllers/export.controller.js): generated on demand, streamed, done.

import { spawn } from "child_process";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT_PATH = path.join(__dirname, "..", "..", "scripts", "build_report.py");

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
