// Tests for the renderer. Test names and failure details come from the pull
// request under review, so several tests feed it hostile input.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { diffResults, parseResults, renderSummary } from "../lib/render.js";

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
// The part of the summary that says what changed, without the full matrix.
const renderDelta = (head, base) => renderSummary(head, base).split("<details>")[0];

test("identical head and base produce no rows", () => {
  const head = results({ tests: [bothPass("one"), bothPass("two")] });
  const delta = diffResults(head, structuredClone(head));
  assert.equal(delta.hasBaseline, true);
  assert.deepEqual(delta.rows, []);
  assert.deepEqual(delta.removed, []);
  assert.match(renderDelta(head, structuredClone(head)), /^No test results changed\.$/m);
});

test("a test only in head is tagged new and shows plain outcomes", () => {
  const head = results({ tests: [bothPass("one"), bothPass("two")] });
  const base = results({ tests: [bothPass("one")] });
  const { rows } = diffResults(head, base);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].name, "two");
  assert.deepEqual(rows[0].tags, ["new"]);
  const [row] = tableRows(renderDelta(head, base));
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
  const [row] = tableRows(renderDelta(head, base));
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
  const text = renderDelta(head, base);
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
  assert.match(tableRows(renderDelta(head, base))[0], /∅ → ✅/);
});

test("a consumer only in base shows outcome → ∅", () => {
  const head = results({ consumers: [["a", "1.0.0"]], tests: [{ name: "one", outcomes: { a: "pass" } }] });
  const base = results({ tests: [bothPass("one")] });
  const text = renderDelta(head, base);
  assert.match(tableRows(text)[0], /✅ → ∅/);
  assert.match(text, /`b`/);
});

test("a version change shows in the column header", () => {
  const head = results({
    consumers: [["a", "1.0.1"], ["b", "2.0.0"]],
    tests: [{ name: "one", outcomes: { a: "fail", b: "pass" } }],
  });
  const base = results({ tests: [bothPass("one")] });
  const header = lines(renderDelta(head, base)).find(line => line.startsWith("| Test"));
  assert.match(header, /`a` `1\.0\.0` → `1\.0\.1`/);
  assert.match(header, /`b` `2\.0\.0` \|/);
});

test("a version change with no result changes is still reported", () => {
  const head = results({ consumers: [["a", "1.0.1"], ["b", "2.0.0"]], tests: [bothPass("one")] });
  const base = results({ tests: [bothPass("one")] });
  const text = renderDelta(head, base);
  assert.match(text, /No test results changed\./);
  assert.match(text, /`a` `1\.0\.0` → `1\.0\.1`/);
});

test("without a baseline the full matrix is shown with a note", () => {
  const head = results({ tests: [bothPass("one"), bothPass("two"), bothPass("three")] });
  for (const text of [renderDelta(head, null), renderSummary(head, null)]) {
    assert.match(text, /^No baseline available; showing the full matrix\.$/m);
    assert.equal(tableRows(text).length, 3);
    assert.doesNotMatch(text, /No test results changed/);
  }
  assert.equal(diffResults(head, null).hasBaseline, false);
});

test("the summary has the full matrix in a details block", () => {
  const head = results({ tests: [bothPass("one"), bothPass("two")] });
  const text = renderSummary(head, structuredClone(head));
  assert.match(text, /^### Consumer matrix\n\nInformational only\. This never blocks a merge\.$/m);
  assert.match(text, /No test results changed\./);
  assert.match(text, /<details>\n<summary>Full matrix \(2 tests\)<\/summary>/);
  assert.match(text, /<\/details>/);
  assert.equal(tableRows(text).length, 2);
});

test("an error cell produces a warning at the top", () => {
  const head = results({ tests: [{ name: "one", outcomes: { a: ["error", "boom"], b: "pass" } }] });
  const text = renderDelta(head, structuredClone(head));
  assert.match(text, /^> \[!WARNING\]\n> 1 result is `error`/m);
  assert.ok(text.indexOf("[!WARNING]") < text.indexOf("No test results changed"));
  const clean = results({ tests: [bothPass("one")] });
  assert.doesNotMatch(renderDelta(clean, null), /WARNING/);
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
  const text = renderDelta(head, base);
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
  const rows = tableRows(renderDelta(head, null));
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
  for (const text of [renderDelta(head, base), renderSummary(head, base), renderDelta(head, null)]) {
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
  const text = renderDelta(head, null);
  const item = lines(text).find(line => line.startsWith("- `s / one`"));
  const detail = item.slice(item.indexOf(": `") + 3, -1);
  assert.equal(detail.length, 200);
});

test("an unknown outcome renders as an error", () => {
  const head = results({ tests: [{ name: "one", outcomes: { a: "pwned", b: "pass" } }] });
  const text = renderDelta(head, null);
  assert.match(tableRows(text)[0], /💥/);
  assert.doesNotMatch(text, /pwned/);
  assert.match(text, /WARNING/);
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
  const text = renderDelta(parsed, null);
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

test("CLI writes the summary", () => {
  const head = tmpFile("head.json", JSON.stringify(results({ tests: [bothPass("one")] })));
  const summary = tmpFile("out/summary.md");
  assert.equal(runCli(["--head", head, "--base", head, "--summary-out", summary]).status, 0);
  const text = fs.readFileSync(summary, "utf8");
  assert.match(text, /No test results changed\./);
  assert.match(text, /<details>/);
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

// Findings from review: malformed or hostile inputs.

test("an outcome that is not a string is an error, with the warning", () => {
  const head = results({ tests: [{ name: "one", outcomes: { a: "pass", b: "pass" } }] });
  head.suites[0].tests[0].results.a.outcome = ["error"];
  head.suites[0].tests[0].results.b.outcome = ["pass"];
  const base = results({ tests: [{ name: "one", outcomes: { a: "error", b: "error" } }] });
  const delta = diffResults(head, base);
  assert.deepEqual(delta.rows, []);
  assert.match(renderDelta(head, base), /2 results are `error`/);
});

test("a result for a consumer that is not declared is ignored", () => {
  const head = results({ consumers: [["a", "1"]], tests: [{ name: "one", outcomes: { a: "pass", ghost: "bogus" } }] });
  const text = renderDelta(head, null);
  assert.doesNotMatch(text, /WARNING|ghost/);
});

test("parseResults rejects a non-string version", () => {
  const text = JSON.stringify({ schemaVersion: 1, consumers: [{ name: "a", version: { toString: 1 } }], suites: [] });
  assert.throws(() => parseResults(text), /invalid results/);
});

test("a version change is reported even when the only other change is a removal", () => {
  const head = results({ consumers: [["a", "2"], ["b", "2.0.0"]], tests: [bothPass("one")] });
  const base = results({ consumers: [["a", "1"], ["b", "2.0.0"]], tests: [bothPass("one"), bothPass("gone")] });
  const text = renderDelta(head, base);
  assert.match(text, /^Consumer versions: `a` `1` → `2`$/m);
  assert.match(text, /^Removed: /m);
  assert.doesNotMatch(text, /No test results changed/);
});

test("control and formatting characters are replaced", () => {
  // Right-to-left override, zero-width space, NUL, line separator, tab.
  const odd = [0x202e, 0x200b, 0x0000, 0x2028, 0x0009].map(c => String.fromCodePoint(c));
  const name = `abc${odd[0]}def${odd[1]}${odd[2]}${odd[3]}ghi${odd[4]}jkl`;
  const head = results({ tests: [{ name, outcomes: { a: "pass", b: "pass" } }] });
  const text = renderDelta(head, null);
  assert.match(text, /`s \/ abc def   ghi jkl`/);
  for (const character of odd) assert.ok(!text.includes(character));
});
