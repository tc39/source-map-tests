// Renders results JSON as markdown on standard output.
//
//   node render.js --head head.json [--base base.json] > summary.md
//
// A base file that is missing, malformed, or of another schema version is
// treated as "no baseline". A head file with any of those problems is an
// error.

import fs from "node:fs";
import { parseArgs } from "node:util";

import { parseResults, renderSummary } from "./lib/render.js";

const { values } = parseArgs({
  options: {
    head: { type: "string" },
    base: { type: "string" },
  },
});
if (!values.head) {
  console.error("usage: node render.js --head <results.json> [--base <results.json>]");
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

process.stdout.write(renderSummary(head, base));
