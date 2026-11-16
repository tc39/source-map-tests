// Renders results JSON as markdown.
//
//   node render.js --head head.json [--base base.json] [--run-url <url>]
//                  [--summary-out summary.md] [--comment-out comment.md]
//
// A base file that is missing, malformed, or of another schema version is
// treated as "no baseline". A head file with any of those problems is an
// error.

import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";

import { parseResults, renderComment, renderSummary } from "./lib/render.js";

const { values } = parseArgs({
  options: {
    head: { type: "string" },
    base: { type: "string" },
    "run-url": { type: "string" },
    "summary-out": { type: "string" },
    "comment-out": { type: "string" },
  },
});
if (!values.head || !(values["summary-out"] || values["comment-out"])) {
  console.error(
    "usage: node render.js --head <results.json> [--base <results.json>] [--run-url <url>] " +
      "[--summary-out <file>] [--comment-out <file>]"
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

function write(file, text) {
  fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  fs.writeFileSync(file, text);
}

if (values["summary-out"]) write(values["summary-out"], renderSummary(head, base));
if (values["comment-out"]) {
  write(values["comment-out"], renderComment(head, base, { runUrl: values["run-url"] }));
}
