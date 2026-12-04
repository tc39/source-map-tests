// Runs every interpreting suite of a built package through every adapter and
// writes the results as JSON.
//
//   node run.js --package ../npm-package --out results.json
//
// The exit code reflects only whether the run itself worked, never how the
// consumers did.

import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";

import adapters from "./adapters/index.js";
import { runSuites } from "./lib/harness.js";
import { loadInterpretingSuites } from "./lib/suites.js";

const OUTCOMES = ["pass", "fail", "lenient", "unsupported", "error"];

const { values } = parseArgs({
  options: { package: { type: "string" }, out: { type: "string" } },
});
if (!values.package || !values.out) {
  console.error("usage: node run.js --package <built package dir> --out <results.json>");
  process.exit(2);
}

const suites = loadInterpretingSuites(values.package);
const results = await runSuites(adapters, suites);

for (const suite of results.suites) {
  for (const test of suite.tests) {
    for (const { name } of results.consumers) {
      if (!test.results[name]) {
        throw new Error(`no result for ${name} on ${suite.name} / ${test.name}`);
      }
    }
  }
}

fs.mkdirSync(path.dirname(path.resolve(values.out)), { recursive: true });
fs.writeFileSync(values.out, JSON.stringify(results, null, 2) + "\n");

for (const { name, version } of results.consumers) {
  const counts = Object.fromEntries(OUTCOMES.map(outcome => [outcome, 0]));
  for (const suite of results.suites) {
    for (const test of suite.tests) counts[test.results[name].outcome]++;
  }
  const summary = OUTCOMES.map(outcome => `${counts[outcome]} ${outcome}`).join(", ");
  console.log(`${name} ${version}: ${summary}`);
}
