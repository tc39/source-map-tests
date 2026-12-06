// Reads test suites from a built @tc39/source-map-tests package directory
// (the output of scripts/build-npm-package.js), the same way an external user
// of the package would.

import fs from "node:fs";
import path from "node:path";

const readJSON = file => JSON.parse(fs.readFileSync(file, "utf8"));

export function loadInterpretingSuites(packageDir) {
  const indexFile = path.join(packageDir, "suites.json");
  if (!fs.existsSync(indexFile)) {
    throw new Error(
      `${indexFile} not found; build the package first with scripts/build-npm-package.js`
    );
  }
  const suites = readJSON(indexFile)
    .suites.filter(suite => suite.kind === "interpreting")
    .map(({ kind, file }) => ({
      kind,
      name: path.basename(file, ".json"),
      tests: readJSON(path.join(packageDir, file)).tests,
    }));
  if (suites.length === 0) {
    throw new Error(`no interpreting suites listed in ${indexFile}`);
  }
  return suites;
}
