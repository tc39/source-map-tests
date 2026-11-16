// Turns results JSON (see ../README.md) into markdown: what changed relative
// to a baseline, and the full test × consumer matrix.
//
// This file must not import anything but Node builtins. The workflow that
// posts the PR comment runs it from the default branch, without installing
// dependencies, on results produced by a pull request. Those results are
// untrusted: every string taken from them goes through `code()`.

export const COMMENT_MARKER = "<!-- consumer-matrix -->";

const SCHEMA_VERSION = 1;
const MAX_COMMENT_LENGTH = 60000;
const MAX_TEXT_LENGTH = 200;
const MAX_REMOVED_LISTED = 50;
const MAX_RUN_URL_LENGTH = 500;
// Bounds on the input, so that a crafted results file cannot make rendering
// expensive or push the fixed parts of a comment past its length limit.
const MAX_CONSUMERS = 20;
const MAX_TESTS = 20000;

const SYMBOLS = {
  pass: "✅",
  fail: "❌",
  lenient: "🔵",
  unsupported: "⬜",
  error: "💥",
};
const ABSENT = "∅";
const LEGEND =
  "✅ pass · ❌ fail · 🔵 lenient (accepted an invalid map; allowed by the spec) · ⬜ unsupported · 💥 error";
const TRUNCATED = "Output truncated; see the full matrix in the job summary.";

// Renders an untrusted string as an inert, single-line code span that cannot
// break out of a table cell.
function code(value) {
  const text = String(value)
    .replace(/[`|\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ")
    .slice(0, MAX_TEXT_LENGTH);
  return text.trim() === "" ? "` `" : "`" + text + "`";
}

const isObject = value => typeof value === "object" && value !== null && !Array.isArray(value);

function invalid(what) {
  throw new Error(`invalid results: ${what}`);
}

// Checks the shape of a results object and returns a clean copy of it. An
// outcome outside the known set becomes "error".
function validate(results) {
  if (!isObject(results)) invalid("not an object");
  if (results.schemaVersion !== SCHEMA_VERSION) {
    invalid(`schemaVersion is ${JSON.stringify(results.schemaVersion)}, expected ${SCHEMA_VERSION}`);
  }
  if (!Array.isArray(results.consumers)) invalid("consumers is not an array");
  if (!Array.isArray(results.suites)) invalid("suites is not an array");

  if (results.consumers.length > MAX_CONSUMERS) invalid(`more than ${MAX_CONSUMERS} consumers`);
  const consumers = results.consumers.map(consumer => {
    if (
      !isObject(consumer) ||
      typeof consumer.name !== "string" ||
      typeof consumer.version !== "string"
    ) {
      invalid("bad consumer entry");
    }
    return { name: consumer.name, version: consumer.version };
  });
  const declared = new Set(consumers.map(consumer => consumer.name));
  let testCount = 0;
  const suites = results.suites.map(suite => {
    if (!isObject(suite) || typeof suite.name !== "string") invalid("bad suite entry");
    if (!Array.isArray(suite.tests)) invalid("suite tests is not an array");
    testCount += suite.tests.length;
    if (testCount > MAX_TESTS) invalid(`more than ${MAX_TESTS} tests`);
    const tests = suite.tests.map(test => {
      if (!isObject(test) || typeof test.name !== "string") invalid("bad test entry");
      if (!isObject(test.results)) invalid("test results is not an object");
      const cells = Object.create(null);
      for (const [consumer, result] of Object.entries(test.results)) {
        // Results for consumers that are not declared have no column.
        if (!declared.has(consumer)) continue;
        if (!isObject(result)) invalid("bad result entry");
        const known = typeof result.outcome === "string" && Object.hasOwn(SYMBOLS, result.outcome);
        const outcome = known ? result.outcome : "error";
        cells[consumer] =
          typeof result.detail === "string" ? { outcome, detail: result.detail } : { outcome };
      }
      const hash = typeof test.hash === "string" ? test.hash : "";
      return { name: test.name, hash, results: cells };
    });
    return { kind: typeof suite.kind === "string" ? suite.kind : "", name: suite.name, tests };
  });
  return { schemaVersion: SCHEMA_VERSION, consumers, suites };
}

export function parseResults(text) {
  return validate(JSON.parse(text));
}

const keyOf = (suite, name) => `${suite}\u0000${name}`;

function indexTests(results) {
  const tests = new Map();
  for (const suite of results.suites) {
    for (const test of suite.tests) tests.set(keyOf(suite.name, test.name), test);
  }
  return tests;
}

// The columns: head's consumers in order, then any that only base has.
function columnsOf(head, base) {
  const baseVersions = new Map((base?.consumers ?? []).map(c => [c.name, c.version]));
  const columns = head.consumers.map(({ name, version }) => ({
    name,
    version,
    baseVersion: base ? baseVersions.get(name) ?? null : version,
  }));
  const inHead = new Set(head.consumers.map(c => c.name));
  for (const { name, version } of base?.consumers ?? []) {
    if (!inHead.has(name)) columns.push({ name, version: null, baseVersion: version });
  }
  return columns;
}

function diffValidated(head, base) {
  const columns = columnsOf(head, base);
  const baseTests = base ? indexTests(base) : new Map();
  const rows = [];

  for (const suite of head.suites) {
    for (const test of suite.tests) {
      const baseTest = baseTests.get(keyOf(suite.name, test.name));
      const tags = [];
      const cells = {};
      let resultChanged = false;
      for (const { name } of columns) {
        const result = test.results[name];
        const cell = { outcome: result?.outcome ?? null };
        if (result?.detail !== undefined) cell.detail = result.detail;
        if (baseTest) {
          const baseOutcome = baseTest.results[name]?.outcome ?? null;
          if (baseOutcome !== cell.outcome) {
            cell.baseOutcome = baseOutcome;
            resultChanged = true;
          }
        }
        cells[name] = cell;
      }
      if (base && !baseTest) tags.push("new");
      if (baseTest && baseTest.hash !== test.hash) tags.push("modified");
      if (resultChanged) tags.push("result changed");
      if (!base || tags.length > 0) rows.push({ suite: suite.name, name: test.name, tags, cells });
    }
  }

  const headTests = indexTests(head);
  const removed = [];
  for (const suite of base?.suites ?? []) {
    for (const test of suite.tests) {
      if (!headTests.has(keyOf(suite.name, test.name))) {
        removed.push({ suite: suite.name, name: test.name });
      }
    }
  }
  return { rows, removed, hasBaseline: base !== null, columns };
}

export function diffResults(head, base) {
  const { rows, removed, hasBaseline } = diffValidated(validate(head), base ? validate(base) : null);
  return { rows, removed, hasBaseline };
}

const symbol = outcome => (outcome === null ? ABSENT : SYMBOLS[outcome]);

const testLabel = row => code(`${row.suite} / ${row.name}`);

function columnHeader({ name, version, baseVersion }) {
  if (version === baseVersion) return `${code(name)} ${code(version)}`;
  const from = baseVersion === null ? ABSENT : code(baseVersion);
  const to = version === null ? ABSENT : code(version);
  return `${code(name)} ${from} → ${to}`;
}

function table(rows, columns, { withTags }) {
  const header = ["Test", ...(withTags ? ["Change"] : []), ...columns.map(columnHeader)];
  const lines = [
    `| ${header.join(" | ")} |`,
    `|${header.map(() => " --- ").join("|")}|`,
  ];
  for (const row of rows) {
    const cells = columns.map(({ name }) => {
      const cell = row.cells[name];
      return "baseOutcome" in cell
        ? `${symbol(cell.baseOutcome)} → ${symbol(cell.outcome)}`
        : symbol(cell.outcome);
    });
    lines.push(
      `| ${[testLabel(row), ...(withTags ? [row.tags.join(", ")] : []), ...cells].join(" | ")} |`
    );
  }
  return lines.join("\n") + "\n\n" + LEGEND;
}

// One line per cell that needs explaining. Lenient cells are left out: their
// detail is always the same.
function detailList(rows, columns) {
  const lines = [];
  for (const row of rows) {
    for (const { name } of columns) {
      const cell = row.cells[name];
      if (cell.detail !== undefined && cell.outcome !== "pass" && cell.outcome !== "lenient") {
        lines.push(`- ${testLabel(row)} · ${code(name)}: ${code(cell.detail)}`);
      }
    }
  }
  return lines.join("\n");
}

function errorWarning(head) {
  let count = 0;
  for (const suite of head.suites) {
    for (const test of suite.tests) {
      for (const result of Object.values(test.results)) {
        if (result.outcome === "error") count++;
      }
    }
  }
  if (count === 0) return null;
  const subject = count === 1 ? "1 result is" : `${count} results are`;
  return (
    "> [!WARNING]\n" +
    `> ${subject} \`error\`: an adapter or the harness threw. ` +
    "The matrix itself may need attention."
  );
}

function removedLine(removed) {
  const listed = removed.slice(0, MAX_REMOVED_LISTED).map(testLabel);
  const more = removed.length - listed.length;
  return `Removed: ${listed.join(", ")}${more > 0 ? `, and ${more} more` : ""}`;
}

function versionChanges(columns) {
  const changed = columns.filter(column => column.version !== column.baseVersion);
  return changed.length === 0 ? null : `Consumer versions: ${changed.map(columnHeader).join(", ")}`;
}

// The blocks that describe what changed, or the whole matrix if there is no
// baseline to compare with.
function deltaBlocks(delta, { includeDetails = true, maxRows = Infinity } = {}) {
  const blocks = [];
  const rows = delta.rows.slice(0, maxRows);
  if (!delta.hasBaseline) {
    blocks.push("No baseline available; showing the full matrix.");
  } else if (delta.rows.length === 0) {
    if (delta.removed.length === 0) blocks.push("No test results changed.");
    // With no table there is no header to show a version change in.
    const versions = versionChanges(delta.columns);
    if (versions) blocks.push(versions);
  }
  if (rows.length > 0) {
    blocks.push(table(rows, delta.columns, { withTags: delta.hasBaseline }));
    const details = includeDetails ? detailList(rows, delta.columns) : "";
    if (details) blocks.push(details);
  }
  if (delta.removed.length > 0) blocks.push(removedLine(delta.removed));
  return blocks;
}

function headerBlocks(head) {
  const blocks = ["### Consumer matrix", "Informational only. This never blocks a merge."];
  const warning = errorWarning(head);
  if (warning) blocks.push(warning);
  return blocks;
}

const join = blocks => blocks.join("\n\n") + "\n";

export function renderSummary(headInput, baseInput) {
  const head = validate(headInput);
  const base = baseInput ? validate(baseInput) : null;
  const delta = diffValidated(head, base);
  const blocks = [...headerBlocks(head), ...deltaBlocks(delta)];
  if (delta.hasBaseline) {
    const full = diffValidated(head, null);
    blocks.push(
      `<details>\n<summary>Full matrix (${full.rows.length} tests)</summary>\n\n` +
        table(full.rows, full.columns, { withTags: false }) +
        "\n\n</details>"
    );
  }
  return join(blocks);
}

const isPlainHttpsUrl = url =>
  typeof url === "string" &&
  url.length <= MAX_RUN_URL_LENGTH &&
  /^https:\/\/[A-Za-z0-9._~\/:?#=&%+-]+$/.test(url);

export function renderComment(headInput, baseInput, { runUrl } = {}) {
  const head = validate(headInput);
  const base = baseInput ? validate(baseInput) : null;
  const delta = diffValidated(head, base);
  const footer = isPlainHttpsUrl(runUrl) ? [`[Full matrix and run details](${runUrl})`] : [];

  const build = options =>
    join([
      COMMENT_MARKER,
      ...headerBlocks(head),
      ...deltaBlocks(delta, options),
      ...footer,
      ...(options.truncated ? [TRUNCATED] : []),
    ]);

  let text = build({});
  if (text.length <= MAX_COMMENT_LENGTH) return text;

  // Too long for a comment: drop the details, then as many rows as needed.
  let maxRows = delta.rows.length;
  text = build({ includeDetails: false, truncated: true });
  while (text.length > MAX_COMMENT_LENGTH && maxRows > 0) {
    maxRows = Math.floor(maxRows / 2);
    text = build({ includeDetails: false, truncated: true, maxRows });
  }
  return text;
}
