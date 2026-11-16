// Tests for the renderer. The results JSON it reads may come from a fork's
// pull request, so several tests feed it hostile input.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import {
  COMMENT_MARKER,
  diffResults,
  parseResults,
  renderComment,
  renderSummary,
} from "../lib/render.js";

const consumersDir = path.resolve(import.meta.dirname, "..");

// tests: [{ suite?, name, hash?, outcomes: { consumer: "pass" | ["fail", "detail"] } }]
function results({ consumers = [["a", "1.0.0"], ["b", "2.0.0"]], tests = [] } = {}) {
  const suites = new Map();
  for (const { suite = "s", name, hash = "h", outcomes } of tests) {
    if (!suites.has(suite)) suites.set(suite, { kind: "interpreting", name: suite, tests: [] });
    suites.get(suite).tests.push({
      name,
      hash,
      results: Object.fromEntries(
        Object.entries(outcomes).map(([consumer, value]) => {
          const [outcome, detail] = [].concat(value);
          return [consumer, detail === undefined ? { outcome } : { outcome, detail }];
        })
      ),
    });
  }
  return {
    schemaVersion: 1,
    consumers: consumers.map(([name, version]) => ({ name, version })),
    suites: [...suites.values()],
  };
}

const bothPass = name => ({ name, outcomes: { a: "pass", b: "pass" } });
const lines = text => text.split("\n");
const tableRows = text => lines(text).filter(line => line.startsWith("| `"));

test("identical head and base produce no rows", () => {
  const head = results({ tests: [bothPass("one"), bothPass("two")] });
  const delta = diffResults(head, structuredClone(head));
  assert.equal(delta.hasBaseline, true);
  assert.deepEqual(delta.rows, []);
  assert.deepEqual(delta.removed, []);
  assert.match(renderComment(head, structuredClone(head), {}), /^No test results changed\.$/m);
});

test("a test only in head is tagged new and shows plain outcomes", () => {
  const head = results({ tests: [bothPass("one"), bothPass("two")] });
  const base = results({ tests: [bothPass("one")] });
  const { rows } = diffResults(head, base);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].name, "two");
  assert.deepEqual(rows[0].tags, ["new"]);
  const [row] = tableRows(renderComment(head, base, {}));
  assert.match(row, /`s \/ two`/);
  assert.match(row, /\| new \|/);
  assert.doesNotMatch(row, /→|∅/);
});

test("a changed hash with the same outcomes is tagged modified", () => {
  const head = results({ tests: [{ ...bothPass("one"), hash: "h2" }] });
  const base = results({ tests: [bothPass("one")] });
  assert.deepEqual(diffResults(head, base).rows[0].tags, ["modified"]);
});

test("a changed outcome is tagged and rendered old → new", () => {
  const head = results({ tests: [{ name: "one", outcomes: { a: ["fail", "why"], b: "pass" } }] });
  const base = results({ tests: [bothPass("one")] });
  const { rows } = diffResults(head, base);
  assert.deepEqual(rows[0].tags, ["result changed"]);
  assert.equal(rows[0].cells.a.outcome, "fail");
  assert.equal(rows[0].cells.a.baseOutcome, "pass");
  const [row] = tableRows(renderComment(head, base, {}));
  assert.match(row, /✅ → ❌/);
  assert.equal(row.match(/→/g).length, 1);
});

test("a test can be both modified and result changed", () => {
  const head = results({ tests: [{ name: "one", hash: "h2", outcomes: { a: "fail", b: "pass" } }] });
  const base = results({ tests: [bothPass("one")] });
  assert.deepEqual(diffResults(head, base).rows[0].tags, ["modified", "result changed"]);
});

test("a test only in base is listed as removed", () => {
  const head = results({ tests: [bothPass("one")] });
  const base = results({ tests: [bothPass("one"), bothPass("gone")] });
  const delta = diffResults(head, base);
  assert.deepEqual(delta.removed, [{ suite: "s", name: "gone" }]);
  const text = renderComment(head, base, {});
  assert.match(text, /^Removed: `s \/ gone`$/m);
  assert.doesNotMatch(text, /No test results changed/);
});

test("tests with the same name in different suites are distinct", () => {
  const head = results({
    tests: [
      { suite: "x", ...bothPass("one") },
      { suite: "y", name: "one", outcomes: { a: "fail", b: "pass" } },
    ],
  });
  const base = results({
    tests: [
      { suite: "x", ...bothPass("one") },
      { suite: "y", ...bothPass("one") },
    ],
  });
  const { rows } = diffResults(head, base);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].suite, "y");
});

test("a consumer only in head shows ∅ → outcome on every row", () => {
  const head = results({ tests: [bothPass("one")] });
  const base = results({ consumers: [["a", "1.0.0"]], tests: [{ name: "one", outcomes: { a: "pass" } }] });
  const { rows } = diffResults(head, base);
  assert.deepEqual(rows[0].tags, ["result changed"]);
  assert.match(tableRows(renderComment(head, base, {}))[0], /∅ → ✅/);
});

test("a consumer only in base shows outcome → ∅", () => {
  const head = results({ consumers: [["a", "1.0.0"]], tests: [{ name: "one", outcomes: { a: "pass" } }] });
  const base = results({ tests: [bothPass("one")] });
  const text = renderComment(head, base, {});
  assert.match(tableRows(text)[0], /✅ → ∅/);
  assert.match(text, /`b`/);
});

test("a version change shows in the column header", () => {
  const head = results({
    consumers: [["a", "1.0.1"], ["b", "2.0.0"]],
    tests: [{ name: "one", outcomes: { a: "fail", b: "pass" } }],
  });
  const base = results({ tests: [bothPass("one")] });
  const header = lines(renderComment(head, base, {})).find(line => line.startsWith("| Test"));
  assert.match(header, /`a` `1\.0\.0` → `1\.0\.1`/);
  assert.match(header, /`b` `2\.0\.0` \|/);
});

test("a version change with no result changes is still reported", () => {
  const head = results({ consumers: [["a", "1.0.1"], ["b", "2.0.0"]], tests: [bothPass("one")] });
  const base = results({ tests: [bothPass("one")] });
  const text = renderComment(head, base, {});
  assert.match(text, /No test results changed\./);
  assert.match(text, /`a` `1\.0\.0` → `1\.0\.1`/);
});

test("without a baseline the full matrix is shown with a note", () => {
  const head = results({ tests: [bothPass("one"), bothPass("two"), bothPass("three")] });
  for (const text of [renderComment(head, null, {}), renderSummary(head, null)]) {
    assert.match(text, /^No baseline available; showing the full matrix\.$/m);
    assert.equal(tableRows(text).length, 3);
    assert.doesNotMatch(text, /No test results changed/);
  }
  assert.equal(diffResults(head, null).hasBaseline, false);
});

test("the comment starts with the marker, links the run, and has no details block", () => {
  const head = results({ tests: [bothPass("one")] });
  const text = renderComment(head, structuredClone(head), {
    runUrl: "https://github.com/tc39/source-map-tests/actions/runs/1",
  });
  assert.equal(COMMENT_MARKER, "<!-- consumer-matrix -->");
  assert.ok(text.startsWith(COMMENT_MARKER + "\n"));
  assert.match(text, /\(https:\/\/github\.com\/tc39\/source-map-tests\/actions\/runs\/1\)/);
  assert.doesNotMatch(text, /<details>/);
  assert.match(text, /^### Consumer matrix$/m);
  assert.match(text, /^Informational only\. This never blocks a merge\.$/m);
});

test("a run URL that is not a plain https URL is left out", () => {
  const head = results({ tests: [bothPass("one")] });
  for (const runUrl of ["javascript:alert(1)", "https://x.invalid/a) [evil](https://e.invalid", "https://x.invalid/a b"]) {
    assert.doesNotMatch(renderComment(head, null, { runUrl }), /\]\(/);
  }
});

test("the summary has the full matrix in a details block", () => {
  const head = results({ tests: [bothPass("one"), bothPass("two")] });
  const text = renderSummary(head, structuredClone(head));
  assert.ok(!text.startsWith(COMMENT_MARKER));
  assert.match(text, /No test results changed\./);
  assert.match(text, /<details>\n<summary>Full matrix \(2 tests\)<\/summary>/);
  assert.match(text, /<\/details>/);
  assert.equal(tableRows(text).length, 2);
});

test("an error cell produces a warning at the top", () => {
  const head = results({ tests: [{ name: "one", outcomes: { a: ["error", "boom"], b: "pass" } }] });
  const text = renderComment(head, structuredClone(head), {});
  assert.match(text, /^> \[!WARNING\]\n> 1 result is `error`/m);
  assert.ok(text.indexOf("[!WARNING]") < text.indexOf("No test results changed"));
  const clean = results({ tests: [bothPass("one")] });
  assert.doesNotMatch(renderComment(clean, null, {}), /WARNING/);
});

test("a legend follows every table", () => {
  const head = results({ tests: [{ name: "one", outcomes: { a: "fail", b: "pass" } }] });
  const base = results({ tests: [bothPass("one")] });
  const text = renderSummary(head, base);
  const legend = "✅ pass · ❌ fail · 🔵 lenient (accepted an invalid map; allowed by the spec) · ⬜ unsupported · 💥 error";
  assert.equal(text.split(legend).length - 1, 2);
});

test("details go in a list under the table, not in cells", () => {
  const head = results({
    tests: [{ name: "one", outcomes: { a: ["fail", "expected X, got Y"], b: ["lenient", "accepted invalid map"] } }],
  });
  const base = results({ tests: [bothPass("one")] });
  const text = renderComment(head, base, {});
  assert.doesNotMatch(tableRows(text)[0], /expected X/);
  assert.match(text, /^- `s \/ one` · `a`: `expected X, got Y`$/m);
  // "accepted invalid map" is the same for every lenient cell; it is not listed.
  assert.doesNotMatch(text, /accepted invalid map`/);
});

test("each outcome has its symbol", () => {
  const head = results({
    consumers: [["a", "1"]],
    tests: ["pass", "fail", "lenient", "unsupported", "error"].map(o => ({ name: o, outcomes: { a: o } })),
  });
  const rows = tableRows(renderComment(head, null, {}));
  assert.deepEqual(
    rows.map(row => row.split("|")[2].trim()),
    ["✅", "❌", "🔵", "⬜", "💥"]
  );
});

const HOSTILE = "@octocat <img src=x onerror=alert(1)> [x](http://e.invalid) | ` <!-- x -->\n## heading";

function assertInert(text) {
  for (const line of lines(text)) {
    // Outside code spans there must be nothing taken from the hostile string.
    const outside = line.split("`").filter((_, i) => i % 2 === 0).join("");
    assert.doesNotMatch(outside, /octocat|<img|http:\/\/e\.invalid|heading/);
  }
}

test("hostile names, versions, and details render as inert code spans", () => {
  const head = results({
    consumers: [[HOSTILE, HOSTILE]],
    tests: [{ suite: HOSTILE, name: HOSTILE, outcomes: { [HOSTILE]: ["fail", HOSTILE] } }],
  });
  const base = results({
    consumers: [[HOSTILE, "0"]],
    tests: [{ suite: HOSTILE, name: "other", outcomes: { [HOSTILE]: "pass" } }],
  });
  for (const text of [renderComment(head, base, {}), renderSummary(head, base), renderComment(head, null, {})]) {
    assertInert(text);
    // A hostile pipe must not add a column: every row has as many cells as
    // the header of the table it belongs to.
    let header;
    for (const line of lines(text)) {
      if (line.startsWith("| Test")) header = line;
      else if (line.startsWith("| `")) {
        assert.equal(line.split("|").length, header.split("|").length);
      }
    }
    assert.ok(tableRows(text).length > 0);
  }
});

test("a long multi-line detail is cut to 200 characters on one line", () => {
  const head = results({
    tests: [{ name: "one", outcomes: { a: ["fail", "x\ny ".repeat(2000)], b: "pass" } }],
  });
  const text = renderComment(head, null, {});
  const item = lines(text).find(line => line.startsWith("- `s / one`"));
  const detail = item.slice(item.indexOf(": `") + 3, -1);
  assert.equal(detail.length, 200);
});

test("an unknown outcome renders as an error", () => {
  const head = results({ tests: [{ name: "one", outcomes: { a: "pwned", b: "pass" } }] });
  const text = renderComment(head, null, {});
  assert.match(tableRows(text)[0], /💥/);
  assert.doesNotMatch(text, /pwned/);
  assert.match(text, /WARNING/);
});

test("a very large delta is truncated to fit a comment", () => {
  const tests = Array.from({ length: 10000 }, (_, i) => ({
    name: `test-number-${i}`,
    outcomes: { a: ["fail", "some detail text"], b: "pass" },
  }));
  const text = renderComment(results({ tests }), results({ tests: [] }), {
    runUrl: "https://github.com/tc39/source-map-tests/actions/runs/1",
  });
  assert.ok(text.length <= 60000, `length ${text.length}`);
  assert.ok(text.endsWith("Output truncated; see the full matrix in the job summary.\n"));
  assert.ok(text.startsWith(COMMENT_MARKER));
  assert.ok(tableRows(text).length > 100);
});

test("parseResults rejects malformed input", () => {
  assert.throws(() => parseResults("not json"));
  assert.throws(() => parseResults("null"));
  assert.throws(() => parseResults(JSON.stringify({ schemaVersion: 2, consumers: [], suites: [] })), /schemaVersion/);
  assert.throws(() => parseResults(JSON.stringify({ schemaVersion: 1, consumers: "x", suites: [] })));
  assert.throws(() => parseResults(JSON.stringify({ schemaVersion: 1, consumers: [], suites: [{ name: "s", tests: [{ name: 1 }] }] })));
});

test("parseResults tolerates odd but harmless shapes", () => {
  const parsed = parseResults(
    JSON.stringify({
      schemaVersion: 1,
      consumers: [{ name: "a", version: "1" }],
      suites: [{ kind: "interpreting", name: "s", tests: [{ name: "__proto__", hash: "h", results: { a: { outcome: "pass", detail: 5 } } }] }],
    })
  );
  const text = renderComment(parsed, null, {});
  assert.match(text, /`s \/ __proto__`/);
});

function runCli(args) {
  return spawnSync("node", [path.join(consumersDir, "render.js"), ...args], { encoding: "utf8" });
}

function tmpFile(name, content) {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "consumers-render-")), name);
  if (content !== undefined) fs.writeFileSync(file, content);
  return file;
}

test("CLI writes both outputs", () => {
  const head = tmpFile("head.json", JSON.stringify(results({ tests: [bothPass("one")] })));
  const summary = tmpFile("summary.md");
  const comment = tmpFile("comment.md");
  const { status } = runCli(["--head", head, "--base", head, "--summary-out", summary, "--comment-out", comment, "--run-url", "https://github.com/o/r/actions/runs/1"]);
  assert.equal(status, 0);
  assert.match(fs.readFileSync(summary, "utf8"), /<details>/);
  const commentText = fs.readFileSync(comment, "utf8");
  assert.ok(commentText.startsWith(COMMENT_MARKER));
  assert.match(commentText, /No test results changed\./);
});

test("CLI treats a missing, malformed, or mismatched base as no baseline", () => {
  const head = tmpFile("head.json", JSON.stringify(results({ tests: [bothPass("one")] })));
  const bases = [
    tmpFile("missing.json"),
    tmpFile("bad.json", "{"),
    tmpFile("v2.json", JSON.stringify({ ...results(), schemaVersion: 2 })),
  ];
  for (const base of bases) {
    const summary = tmpFile("summary.md");
    const { status } = runCli(["--head", head, "--base", base, "--summary-out", summary]);
    assert.equal(status, 0);
    assert.match(fs.readFileSync(summary, "utf8"), /No baseline available/);
  }
});

test("CLI exits non-zero when head is malformed or missing", () => {
  const summary = tmpFile("summary.md");
  assert.notEqual(runCli(["--head", tmpFile("bad.json", "{"), "--summary-out", summary]).status, 0);
  assert.notEqual(runCli(["--head", tmpFile("missing.json"), "--summary-out", summary]).status, 0);
  assert.notEqual(runCli([]).status, 0);
  assert.ok(!fs.existsSync(summary));
});

test("the renderer imports only Node builtins", () => {
  for (const file of ["lib/render.js", "render.js"]) {
    const source = fs.readFileSync(path.join(consumersDir, file), "utf8");
    const specifiers = [...source.matchAll(/\bfrom\s+["']([^"']+)["']|\bimport\s*\(\s*["']([^"']+)["']/g)].map(m => m[1] ?? m[2]);
    assert.ok(specifiers.length > 0 || file === "lib/render.js");
    for (const specifier of specifiers) {
      assert.ok(
        specifier.startsWith("node:") || (file === "render.js" && specifier === "./lib/render.js"),
        `${file} imports ${specifier}`
      );
    }
  }
});

// Findings from review: inputs a fork could craft.

test("an outcome that is not a string is an error, with the warning", () => {
  const head = results({ tests: [{ name: "one", outcomes: { a: "pass", b: "pass" } }] });
  head.suites[0].tests[0].results.a.outcome = ["error"];
  head.suites[0].tests[0].results.b.outcome = ["pass"];
  const base = results({ tests: [{ name: "one", outcomes: { a: "error", b: "error" } }] });
  const delta = diffResults(head, base);
  assert.deepEqual(delta.rows, []);
  assert.match(renderComment(head, base, {}), /2 results are `error`/);
});

test("a result for a consumer that is not declared is ignored", () => {
  const head = results({ consumers: [["a", "1"]], tests: [{ name: "one", outcomes: { a: "pass", ghost: "bogus" } }] });
  const text = renderComment(head, null, {});
  assert.doesNotMatch(text, /WARNING|ghost/);
});

test("parseResults rejects a non-string version and oversized inputs", () => {
  const withConsumers = consumers => JSON.stringify({ schemaVersion: 1, consumers, suites: [] });
  assert.throws(() => parseResults(withConsumers([{ name: "a", version: { toString: 1 } }])), /invalid results/);
  const many = Array.from({ length: 21 }, (_, i) => ({ name: `c${i}`, version: "1" }));
  assert.throws(() => parseResults(withConsumers(many)), /invalid results: more than 20 consumers/);
  const tests = Array.from({ length: 20001 }, (_, i) => ({ name: `t${i}`, hash: "h", results: {} }));
  assert.throws(
    () => parseResults(JSON.stringify({ schemaVersion: 1, consumers: [], suites: [{ name: "s", tests }] })),
    /invalid results: more than 20000 tests/
  );
});

test("the comment stays within the limit with the most and longest consumers allowed", () => {
  const long = prefix => prefix + "x".repeat(300);
  const consumers = version => Array.from({ length: 20 }, (_, i) => [long(`c${i}-`), long(version)]);
  const outcomes = Object.fromEntries(consumers("1").map(([name]) => [name, ["fail", long("d")]]));
  const tests = Array.from({ length: 3000 }, (_, i) => ({ name: long(`t${i}-`), outcomes }));
  const head = results({ consumers: consumers("2"), tests });
  const noRows = renderComment(results({ consumers: consumers("2") }), results({ consumers: consumers("1") }), {});
  assert.match(noRows, /^Consumer versions: /m);
  assert.ok(noRows.length <= 60000, `length ${noRows.length}`);
  for (const base of [null, results({ consumers: consumers("1"), tests: tests.slice(0, 1500).map(t => ({ ...t, name: "gone-" + t.name })) })]) {
    const text = renderComment(head, base, { runUrl: "https://github.com/o/r/actions/runs/1" });
    assert.ok(text.length <= 60000, `length ${text.length}`);
  }
});

test("an overlong run URL is left out", () => {
  const head = results({ tests: [bothPass("one")] });
  const runUrl = "https://github.com/" + "a".repeat(600);
  assert.doesNotMatch(renderComment(head, null, { runUrl }), /\]\(/);
});

test("a version change is reported even when the only other change is a removal", () => {
  const head = results({ consumers: [["a", "2"], ["b", "2.0.0"]], tests: [bothPass("one")] });
  const base = results({ consumers: [["a", "1"], ["b", "2.0.0"]], tests: [bothPass("one"), bothPass("gone")] });
  const text = renderComment(head, base, {});
  assert.match(text, /^Consumer versions: `a` `1` → `2`$/m);
  assert.match(text, /^Removed: /m);
  assert.doesNotMatch(text, /No test results changed/);
});

test("control and formatting characters are replaced", () => {
  // Right-to-left override, zero-width space, NUL, line separator, tab.
  const odd = [0x202e, 0x200b, 0x0000, 0x2028, 0x0009].map(c => String.fromCodePoint(c));
  const name = `abc${odd[0]}def${odd[1]}${odd[2]}${odd[3]}ghi${odd[4]}jkl`;
  const head = results({ tests: [{ name, outcomes: { a: "pass", b: "pass" } }] });
  const text = renderComment(head, null, {});
  assert.match(text, /`s \/ abc def   ghi jkl`/);
  for (const character of odd) assert.ok(!text.includes(character));
});
