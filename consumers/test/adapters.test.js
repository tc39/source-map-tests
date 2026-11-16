// Smoke tests for the real adapters. They check that each adapter translates
// its consumer's API correctly: that a plain mapping is found, that an invalid
// map is seen to be rejected, and so on.
//
// They run on a frozen copy of a few tests (fixtures/interpreting.json), not
// on the repository's current tests, and they assert only what a correct
// consumer always does. This matters because these tests gate the CI job: a
// pull request that changes a test, or a consumer release that fixes a quirk,
// must change the matrix, not break it.

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { before, test } from "node:test";

import adapters from "../adapters/index.js";
import { runTest } from "../lib/harness.js";
import { loadInterpretingSuites } from "../lib/suites.js";

const consumersDir = path.resolve(import.meta.dirname, "..");
const repoRoot = path.resolve(consumersDir, "..");
const packageDir = path.join(repoRoot, "npm-package");

const readJSON = file => JSON.parse(fs.readFileSync(file, "utf8"));
const fixtures = readJSON(path.join(import.meta.dirname, "fixtures/interpreting.json")).tests;
const pinned = readJSON(path.join(consumersDir, "package.json")).dependencies;

const byName = Object.fromEntries(adapters.map(adapter => [adapter.name, adapter]));

function find(name) {
  const found = fixtures.find(t => t.name === name);
  if (!found) throw new Error(`no fixture named ${name}`);
  return found;
}

const outcome = async (adapterName, testName) =>
  (await runTest(byName[adapterName], find(testName))).outcome;

test("the adapters are listed in a fixed order", () => {
  assert.deepEqual(
    adapters.map(a => a.name),
    ["source-map", "trace-mapping", "node"]
  );
});

for (const name of ["source-map", "trace-mapping", "node"]) {
  test(`${name}: basicMapping passes`, async () => {
    assert.deepEqual(await runTest(byName[name], find("basicMapping")), { outcome: "pass" });
  });

  test(`${name}: a map without mappings is seen to be rejected`, async () => {
    assert.equal(await outcome(name, "mappingsMissing"), "pass");
  });

  test(`${name}: an unmapped position is not an error`, async () => {
    assert.notEqual(await outcome(name, "sourcesNullSourcesContentNonNull"), "error");
  });
}

test("source-map: reports the version pinned in package.json", () => {
  assert.equal(byName["source-map"].version, pinned["source-map"]);
});

test("trace-mapping: reports the version pinned in package.json", () => {
  assert.equal(byName["trace-mapping"].version, pinned["@jridgewell/trace-mapping"]);
});

test("node: reports the running Node version", () => {
  assert.equal(byName.node.version, process.versions.node);
});

test("source-map: mappings are decoded eagerly, so a bad VLQ is rejected", async () => {
  assert.equal(await outcome("source-map", "invalidVLQDueToNonBase64Character"), "pass");
});

test("source-map: sources are resolved with sourceRoot", async () => {
  assert.equal(await outcome("source-map", "sourceRootResolution"), "pass");
});

test("trace-mapping: sources are resolved with sourceRoot", async () => {
  assert.equal(await outcome("trace-mapping", "sourceRootResolution"), "pass");
});

test("trace-mapping: the ignore list is exposed", async () => {
  assert.equal(await outcome("trace-mapping", "ignoreListValid1"), "pass");
});

test("trace-mapping: index maps are accepted", async () => {
  const result = await runTest(byName["trace-mapping"], find("indexMapWithMissingFile"));
  assert.doesNotMatch(result.detail ?? "", /^rejected valid map/);
  assert.notEqual(result.outcome, "error");
});

test("node: ignore-list tests are unsupported", async () => {
  assert.equal(await outcome("node", "ignoreListValid1"), "unsupported");
});

// run.js is exercised on the repository's current tests, whatever they are.
let liveSuites;
before(() => {
  execFileSync("node", ["scripts/build-npm-package.js"], { cwd: repoRoot, stdio: "pipe" });
  liveSuites = loadInterpretingSuites(packageDir);
});

const runCli = args =>
  spawnSync("node", [path.join(consumersDir, "run.js"), ...args], { encoding: "utf8" });

const tmpOut = name =>
  path.join(fs.mkdtempSync(path.join(os.tmpdir(), "consumers-run-")), name);

test("run.js writes results for every suite and consumer", () => {
  const out = tmpOut("head.json");
  const { status, stdout } = runCli(["--package", packageDir, "--out", out]);
  assert.equal(status, 0);
  const results = readJSON(out);
  assert.equal(results.schemaVersion, 1);
  assert.deepEqual(
    results.suites.map(s => [s.name, s.tests.length]),
    liveSuites.map(s => [s.name, s.tests.length])
  );
  assert.deepEqual(
    results.consumers.map(c => c.name),
    ["source-map", "trace-mapping", "node"]
  );
  for (const name of ["source-map", "trace-mapping", "node"]) {
    assert.match(stdout, new RegExp(`^${name} .* pass, .* error$`, "m"));
  }
});

test("run.js exits 0 whatever the outcomes, including errors", () => {
  const packageWithOddTest = fs.mkdtempSync(path.join(os.tmpdir(), "consumers-pkg-"));
  fs.mkdirSync(path.join(packageWithOddTest, "interpreting"));
  fs.writeFileSync(
    path.join(packageWithOddTest, "suites.json"),
    JSON.stringify({ suites: [{ kind: "interpreting", file: "interpreting/odd.json" }] })
  );
  const odd = structuredClone(find("basicMapping"));
  odd.testActions.push({ actionType: "checkSomethingNew" });
  fs.writeFileSync(
    path.join(packageWithOddTest, "interpreting/odd.json"),
    JSON.stringify({ tests: [odd, find("sourceRootResolution")] })
  );

  const out = tmpOut("head.json");
  assert.equal(runCli(["--package", packageWithOddTest, "--out", out]).status, 0);
  const [oddResult, other] = readJSON(out).suites[0].tests;
  for (const name of ["source-map", "trace-mapping", "node"]) {
    assert.equal(oddResult.results[name].outcome, "error");
    assert.notEqual(other.results[name].outcome, "error");
  }
});

test("run.js creates the output directory if needed", () => {
  const out = tmpOut("a/b/head.json");
  assert.equal(runCli(["--package", packageDir, "--out", out]).status, 0);
  assert.ok(fs.existsSync(out));
});

test("run.js exits non-zero when the package cannot be read", () => {
  const out = tmpOut("head.json");
  const { status, stderr } = runCli(["--package", "/nonexistent", "--out", out]);
  assert.notEqual(status, 0);
  assert.match(stderr, /suites\.json/);
  assert.ok(!fs.existsSync(out));
});

test("run.js exits non-zero without its required flags", () => {
  assert.notEqual(runCli([]).status, 0);
});
