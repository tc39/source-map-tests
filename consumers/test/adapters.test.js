// Smoke tests for the real adapters against the real built package. These pin
// adapter behavior (API translation), not consumer conformance: each expected
// outcome below is one that the consumer's own test runner also records.

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { before, test } from "node:test";

import adapters from "../adapters/index.js";
import { runSuites, runTest } from "../lib/harness.js";
import { loadInterpretingSuites } from "../lib/suites.js";

const consumersDir = path.resolve(import.meta.dirname, "..");
const repoRoot = path.resolve(consumersDir, "..");
const packageDir = path.join(repoRoot, "npm-package");

let suites;
before(() => {
  execFileSync("node", ["scripts/build-npm-package.js"], { cwd: repoRoot, stdio: "pipe" });
  suites = loadInterpretingSuites(packageDir);
});

const byName = Object.fromEntries(adapters.map(adapter => [adapter.name, adapter]));

function find(name) {
  for (const suite of suites) {
    const found = suite.tests.find(t => t.name === name);
    if (found) return found;
  }
  throw new Error(`no test named ${name}`);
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
  test(`${name}: has a version`, () => {
    assert.match(byName[name].version, /^\d+\.\d+\.\d+/);
  });

  test(`${name}: basicMapping passes`, async () => {
    assert.deepEqual(await runTest(byName[name], find("basicMapping")), { outcome: "pass" });
  });

  test(`${name}: mappingsMissing is rejected`, async () => {
    assert.equal(await outcome(name, "mappingsMissing"), "pass");
  });
}

test("source-map: reports the pinned package version", () => {
  assert.equal(byName["source-map"].version, "0.8.0");
});

test("trace-mapping: reports the pinned package version", () => {
  assert.equal(byName["trace-mapping"].version, "0.3.31");
});

test("node: reports the running Node version", () => {
  assert.equal(byName.node.version, process.versions.node);
});

test("source-map: mappings are decoded eagerly, so a bad VLQ is rejected", async () => {
  assert.equal(await outcome("source-map", "invalidVLQDueToNonBase64Character"), "pass");
});

test("source-map: sourceRoot is applied", async () => {
  assert.equal(await outcome("source-map", "sourceRootResolution"), "pass");
});

// Both libraries report a null entry in `sources` as a URL. The adapters pass
// that through unchanged, so the matrix shows what a user of the library gets.
test("source-map: a null source is reported as the URL <base>null, untranslated", async () => {
  const result = await runTest(byName["source-map"], find("sourcesNullSourcesContentNonNull"));
  assert.equal(result.outcome, "fail");
  assert.match(result.detail, /got \{"source":"https:\/\/test\.invalid\/dir\/null"/);
});

test("trace-mapping: a null source is reported as the URL <base>, untranslated", async () => {
  const result = await runTest(byName["trace-mapping"], find("sourcesNullSourcesContentNonNull"));
  assert.equal(result.outcome, "fail");
  assert.match(result.detail, /got \{"source":"https:\/\/test\.invalid\/dir\/"/);
});

test("trace-mapping: sourceRoot is applied", async () => {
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

test("node: sourceRoot is not applied by the SourceMap class", async () => {
  assert.equal(await outcome("node", "sourceRootResolution"), "fail");
});

test("node: an unmapped position is not an error", async () => {
  assert.notEqual(await outcome("node", "sourcesNullSourcesContentNonNull"), "error");
});

test("no adapter produces an error cell on the current suites", async () => {
  const results = await runSuites(adapters, suites);
  const errors = [];
  for (const suite of results.suites) {
    for (const t of suite.tests) {
      for (const [consumer, result] of Object.entries(t.results)) {
        if (result.outcome === "error") {
          errors.push(`${suite.name}/${t.name}/${consumer}: ${result.detail}`);
        }
      }
    }
  }
  assert.deepEqual(errors, []);
});

const runCli = args =>
  spawnSync("node", [path.join(consumersDir, "run.js"), ...args], { encoding: "utf8" });

test("run.js writes results for every suite and consumer", () => {
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "consumers-run-")), "head.json");
  const { status, stdout } = runCli(["--package", packageDir, "--out", out]);
  assert.equal(status, 0);
  const results = JSON.parse(fs.readFileSync(out, "utf8"));
  assert.equal(results.schemaVersion, 1);
  assert.deepEqual(
    results.suites.map(s => s.name),
    suites.map(s => s.name)
  );
  assert.deepEqual(
    results.suites.map(s => s.tests.length),
    suites.map(s => s.tests.length)
  );
  assert.deepEqual(
    results.consumers.map(c => c.name),
    ["source-map", "trace-mapping", "node"]
  );
  for (const name of ["source-map", "trace-mapping", "node"]) {
    assert.match(stdout, new RegExp(`^${name} .*pass`, "m"));
  }
});

test("run.js creates the output directory if needed", () => {
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "consumers-run-")), "a/b/head.json");
  assert.equal(runCli(["--package", packageDir, "--out", out]).status, 0);
  assert.ok(fs.existsSync(out));
});

test("run.js exits non-zero when the package cannot be read", () => {
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "consumers-run-")), "head.json");
  const { status, stderr } = runCli(["--package", "/nonexistent", "--out", out]);
  assert.notEqual(status, 0);
  assert.match(stderr, /suites\.json/);
  assert.ok(!fs.existsSync(out));
});

test("run.js exits non-zero without its required flags", () => {
  assert.notEqual(runCli([]).status, 0);
});
