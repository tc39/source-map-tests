// Self-test for the harness, using a fake in-memory adapter. If this fails,
// the matrix itself is broken, independently of any real consumer.

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { loadInterpretingSuites } from "../lib/suites.js";

import {
  MAP_BASE_URL,
  mapUrlFor,
  resolveSource,
  runSuites,
  runTest,
} from "../lib/harness.js";

const UNMAPPED = { source: null, line: null, column: null, name: null };

// A fake "source map" is JSON with:
//   reject: true            -> load throws
//   positions: {"l:c": pos} -> lookup table
//   ignored: [...]          -> ignore list
//   throwOnLookup: true     -> originalPositionFor throws
function fakeAdapter(overrides = {}) {
  const calls = { load: 0, disposed: [] };
  return {
    name: "fake",
    version: "1.2.3",
    supports: { ignoreList: true },
    calls,
    load(text, mapUrl) {
      calls.load++;
      const map = JSON.parse(text);
      if (map.reject) throw new Error("bad map");
      return { map, mapUrl };
    },
    originalPositionFor(handle, line, column) {
      if (handle.map.throwOnLookup) throw new Error("boom");
      return handle.map.positions?.[`${line}:${column}`] ?? UNMAPPED;
    },
    ignoreList(handle) {
      return handle.map.ignored ?? [];
    },
    dispose(handle) {
      calls.disposed.push(handle);
    },
    ...overrides,
  };
}

const mapFile = (map, name = "t.js.map") => ({
  path: `interpreting/resources/${name}`,
  content: JSON.stringify(map),
});

function testCase({ map = {}, valid = true, actions = [], name = "t" } = {}) {
  return {
    name,
    description: "",
    sourceMapIsValid: valid,
    baseFile: { path: "interpreting/resources/t.js", content: "" },
    sourceMapFile: mapFile(map),
    testActions: actions,
  };
}

const checkMapping = (line, column, source, oLine, oColumn, name = null) => ({
  actionType: "checkMapping",
  generatedLine: line,
  generatedColumn: column,
  originalSource: source,
  originalLine: oLine,
  originalColumn: oColumn,
  mappedName: name,
});

const pos = (source, line, column, name = null) => ({ source, line, column, name });

test("mapUrlFor uses the synthetic base URL and the file's last path segment", () => {
  assert.equal(MAP_BASE_URL, "https://test.invalid/dir/");
  assert.equal(
    mapUrlFor({ path: "interpreting/resources/x.js.map" }),
    "https://test.invalid/dir/x.js.map"
  );
});

test("resolveSource resolves against the map URL and keeps null", () => {
  const url = "https://test.invalid/dir/x.js.map";
  assert.equal(resolveSource("a.js", url), "https://test.invalid/dir/a.js");
  assert.equal(resolveSource("/abs/a.js", url), "https://test.invalid/abs/a.js");
  assert.equal(resolveSource("https://other.invalid/a.js", url), "https://other.invalid/a.js");
  assert.equal(resolveSource(null, url), null);
});

test("valid map with a matching checkMapping passes", async () => {
  const result = await runTest(
    fakeAdapter(),
    testCase({
      map: { positions: { "0:9": pos("a.js", 1, 2, "foo") } },
      actions: [checkMapping(0, 9, "a.js", 1, 2, "foo")],
    })
  );
  assert.deepEqual(result, { outcome: "pass" });
});

test("invalid map that the consumer rejects passes", async () => {
  const result = await runTest(fakeAdapter(), testCase({ map: { reject: true }, valid: false }));
  assert.deepEqual(result, { outcome: "pass" });
});

test("valid map that the consumer rejects fails", async () => {
  const result = await runTest(fakeAdapter(), testCase({ map: { reject: true } }));
  assert.equal(result.outcome, "fail");
  assert.equal(result.detail, "rejected valid map: bad map");
});

test("invalid map that the consumer accepts is lenient", async () => {
  const result = await runTest(fakeAdapter(), testCase({ valid: false }));
  assert.deepEqual(result, { outcome: "lenient", detail: "accepted invalid map" });
});

test("checkMapping with the wrong column fails and names the action", async () => {
  const result = await runTest(
    fakeAdapter(),
    testCase({
      map: { positions: { "0:9": pos("a.js", 1, 3) } },
      actions: [checkMapping(0, 9, "a.js", 1, 2)],
    })
  );
  assert.equal(result.outcome, "fail");
  assert.equal(result.detail, "action 0 (checkMapping 0:9): column: expected 2, got 3");
});

test("checkMapping with the wrong name fails", async () => {
  const result = await runTest(
    fakeAdapter(),
    testCase({
      map: { positions: { "0:9": pos("a.js", 1, 2, "bar") } },
      actions: [checkMapping(0, 9, "a.js", 1, 2, "foo")],
    })
  );
  assert.equal(result.outcome, "fail");
  assert.match(result.detail, /: name: expected "foo", got "bar"$/);
});

test("the first failing action is the one reported", async () => {
  const result = await runTest(
    fakeAdapter(),
    testCase({
      map: { positions: { "0:0": pos("a.js", 0, 0), "0:5": pos("a.js", 9, 9) } },
      actions: [checkMapping(0, 0, "a.js", 0, 0), checkMapping(0, 5, "a.js", 0, 5)],
    })
  );
  assert.equal(result.outcome, "fail");
  assert.match(result.detail, /^action 1 /);
});

test("a consumer that returns an absolute URL matches a relative expectation", async () => {
  const result = await runTest(
    fakeAdapter(),
    testCase({
      map: { positions: { "0:0": pos("https://test.invalid/dir/a.js", 0, 0) } },
      actions: [checkMapping(0, 0, "a.js", 0, 0)],
    })
  );
  assert.equal(result.outcome, "pass");
});

test("a consumer that ignores sourceRoot fails", async () => {
  const result = await runTest(
    fakeAdapter(),
    testCase({
      map: { positions: { "0:0": pos("a.js", 0, 0) } },
      actions: [checkMapping(0, 0, "root/a.js", 0, 0)],
    })
  );
  assert.equal(result.outcome, "fail");
  // Sources under the synthetic map directory are shown relative to it.
  assert.match(result.detail, /: source: expected "<map dir>\/root\/a\.js", got "<map dir>\/a\.js"$/);
});

test("a root-relative expectation resolves against the map URL's origin", async () => {
  const result = await runTest(
    fakeAdapter(),
    testCase({
      map: { positions: { "0:0": pos("https://test.invalid/abs/a.js", 0, 0) } },
      actions: [checkMapping(0, 0, "/abs/a.js", 0, 0)],
    })
  );
  assert.equal(result.outcome, "pass");
});

test("an expected unmapped position matches an all-null answer", async () => {
  const result = await runTest(
    fakeAdapter(),
    testCase({ actions: [checkMapping(0, 0, null, null, null)] })
  );
  assert.equal(result.outcome, "pass");
});

test("checkIgnoreList is unsupported when the adapter has no ignore-list API", async () => {
  const adapter = fakeAdapter({ supports: { ignoreList: false } });
  const result = await runTest(
    adapter,
    testCase({ actions: [{ actionType: "checkIgnoreList", present: ["a.js"] }] })
  );
  assert.deepEqual(result, { outcome: "unsupported", detail: "no ignore-list API" });
  assert.equal(adapter.calls.load, 0);
});

test("checkIgnoreList passes when every entry is present", async () => {
  const result = await runTest(
    fakeAdapter(),
    testCase({
      map: { ignored: ["https://test.invalid/dir/a.js", "b.js"] },
      actions: [{ actionType: "checkIgnoreList", present: ["a.js", "b.js"] }],
    })
  );
  assert.equal(result.outcome, "pass");
});

test("checkIgnoreList fails and names a missing entry", async () => {
  const result = await runTest(
    fakeAdapter(),
    testCase({
      map: { ignored: ["a.js"] },
      actions: [{ actionType: "checkIgnoreList", present: ["a.js", "missing.js"] }],
    })
  );
  assert.equal(result.outcome, "fail");
  assert.match(result.detail, /^action 0 \(checkIgnoreList\): /);
  assert.match(result.detail, /missing\.js/);
  assert.doesNotMatch(result.detail, /a\.js.*a\.js/);
});

const transitive = intermediateMaps => ({
  ...checkMapping(0, 0, "orig.ts", 5, 6, "n"),
  actionType: "checkMappingTransitive",
  intermediateMaps,
});

test("checkMappingTransitive follows the intermediate maps in order", async () => {
  const result = await runTest(
    fakeAdapter(),
    testCase({
      map: { positions: { "0:0": pos("mid.js", 3, 4) } },
      actions: [
        transitive([mapFile({ positions: { "3:4": pos("orig.ts", 5, 6, "n") } }, "mid.js.map")]),
      ],
    })
  );
  assert.equal(result.outcome, "pass");
});

test("checkMappingTransitive fails when an intermediate map is rejected", async () => {
  const result = await runTest(
    fakeAdapter(),
    testCase({
      map: { positions: { "0:0": pos("mid.js", 3, 4) } },
      actions: [transitive([mapFile({ reject: true }, "mid.js.map")])],
    })
  );
  assert.equal(result.outcome, "fail");
  assert.match(result.detail, /rejected intermediate map: bad map/);
});

test("checkMappingTransitive stops at an unmapped hop and compares nulls", async () => {
  const result = await runTest(
    fakeAdapter(),
    testCase({ actions: [transitive([mapFile({}, "mid.js.map")])] })
  );
  assert.equal(result.outcome, "fail");
  assert.match(result.detail, /: source: expected "<map dir>\/orig\.ts", got null; line: expected 5, got null; /);
});

test("an exception during lookup is an error, not a verdict", async () => {
  const result = await runTest(
    fakeAdapter(),
    testCase({ map: { throwOnLookup: true }, actions: [checkMapping(0, 0, "a.js", 0, 0)] })
  );
  assert.deepEqual(result, { outcome: "error", detail: "boom" });
});

test("every loaded handle is disposed, including intermediates and after an error", async () => {
  const ok = fakeAdapter();
  await runTest(
    ok,
    testCase({
      map: { positions: { "0:0": pos("mid.js", 3, 4) } },
      actions: [
        transitive([mapFile({ positions: { "3:4": pos("orig.ts", 5, 6, "n") } }, "mid.js.map")]),
      ],
    })
  );
  assert.equal(ok.calls.disposed.length, 2);

  const failing = fakeAdapter();
  await runTest(
    failing,
    testCase({ map: { throwOnLookup: true }, actions: [checkMapping(0, 0, "a.js", 0, 0)] })
  );
  assert.equal(failing.calls.disposed.length, 1);
});

test("an adapter without dispose works", async () => {
  const result = await runTest(fakeAdapter({ dispose: undefined }), testCase());
  assert.equal(result.outcome, "pass");
});

const suiteOf = tests => [{ kind: "interpreting", name: "s", tests }];

test("runSuites produces the results shape", async () => {
  const results = await runSuites(
    [fakeAdapter(), fakeAdapter({ name: "other", version: "9" })],
    suiteOf([testCase({ name: "one" }), testCase({ name: "two", valid: false })])
  );
  assert.equal(results.schemaVersion, 1);
  assert.deepEqual(results.consumers, [
    { name: "fake", version: "1.2.3" },
    { name: "other", version: "9" },
  ]);
  assert.equal(results.suites.length, 1);
  assert.equal(results.suites[0].kind, "interpreting");
  assert.equal(results.suites[0].name, "s");
  const [one, two] = results.suites[0].tests;
  assert.equal(one.name, "one");
  assert.match(one.hash, /^[0-9a-f]{64}$/);
  assert.deepEqual(one.results, { fake: { outcome: "pass" }, other: { outcome: "pass" } });
  assert.equal(two.results.fake.outcome, "lenient");
});

test("runSuites keeps going when an adapter errors on one test", async () => {
  const results = await runSuites(
    [fakeAdapter()],
    suiteOf([
      testCase({ name: "bad", map: { throwOnLookup: true }, actions: [checkMapping(0, 0, "a.js", 0, 0)] }),
      testCase({ name: "good" }),
    ])
  );
  const [bad, good] = results.suites[0].tests;
  assert.equal(bad.results.fake.outcome, "error");
  assert.equal(good.results.fake.outcome, "pass");
});

test("runSuites turns an adapter that throws a non-Error into an error cell", async () => {
  const adapter = fakeAdapter({
    originalPositionFor() {
      throw "a string";
    },
  });
  const results = await runSuites(
    [adapter],
    suiteOf([testCase({ actions: [checkMapping(0, 0, "a.js", 0, 0)] })])
  );
  assert.deepEqual(results.suites[0].tests[0].results.fake, { outcome: "error", detail: "a string" });
});

test("the hash depends on the test's content", async () => {
  const run = async map =>
    (await runSuites([fakeAdapter()], suiteOf([testCase({ map })]))).suites[0].tests[0].hash;
  assert.equal(await run({ ignored: ["a"] }), await run({ ignored: ["a"] }));
  assert.notEqual(await run({ ignored: ["a"] }), await run({ ignored: ["b"] }));
});

test("details are truncated to 300 characters", async () => {
  const adapter = fakeAdapter({
    load() {
      throw new Error("x".repeat(1000));
    },
  });
  const results = await runSuites([adapter], suiteOf([testCase()]));
  assert.equal(results.suites[0].tests[0].results.fake.detail.length, 300);
});

function writePackage(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "consumers-suites-"));
  for (const [file, data] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), JSON.stringify(data));
  }
  return dir;
}

test("loadInterpretingSuites returns only interpreting suites, named by file", () => {
  const dir = writePackage({
    "suites.json": {
      suites: [
        { kind: "interpreting", file: "interpreting/source-map-spec.json" },
        { kind: "decoding", file: "decoding/scopes.json" },
      ],
    },
    "interpreting/source-map-spec.json": { tests: [testCase({ name: "one" })] },
    "decoding/scopes.json": { tests: [] },
  });
  const suites = loadInterpretingSuites(dir);
  assert.equal(suites.length, 1);
  assert.equal(suites[0].kind, "interpreting");
  assert.equal(suites[0].name, "source-map-spec");
  assert.equal(suites[0].tests[0].name, "one");
});

test("loadInterpretingSuites throws when suites.json is missing", () => {
  const dir = writePackage({});
  assert.throws(() => loadInterpretingSuites(dir), /suites\.json/);
});

test("loadInterpretingSuites throws when there is no interpreting suite", () => {
  const dir = writePackage({
    "suites.json": { suites: [{ kind: "decoding", file: "decoding/scopes.json" }] },
  });
  assert.throws(() => loadInterpretingSuites(dir), /no interpreting suites/);
});
