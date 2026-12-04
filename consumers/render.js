// Renders results JSON as markdown.
//
//   node render.js --head head.json [--base base.json] --summary-out summary.md
//
// A base file that is missing, malformed, or of another schema version is
// treated as "no baseline". A head file with any of those problems is an
// error.

import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";

import { parseResults, renderSummary } from "./lib/render.js";

const { values } = parseArgs({
  options: {
    head: { type: "string" },
    base: { type: "string" },
    "summary-out": { type: "string" },
  },
});
if (!values.head || !values["summary-out"]) {
  console.error(
    "usage: node render.js --head <results.json> [--base <results.json>] --summary-out <file>"
  );
  process.exit(2);
}

const head = parseResults(fs.readFileSync(values.head, "utf8"));

let base = null;
if (values.base) {
  try {
    base = parseResults(fs.readFileSync(values.base, "utf8"));
  } catch (e) {
    console.error(`No usable baseline (${e.message}); rendering without one.`);
  }
}

const out = values["summary-out"];
fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
fs.writeFileSync(out, renderSummary(head, base));
