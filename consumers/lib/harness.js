// Runs interpreting tests through consumer adapters and decides the outcome of
// each test. All test semantics live here; adapters only translate a
// consumer's API (see ../README.md).
//
// Each consumer runs in a child process (./child.js), so that a consumer that
// crashes or hangs on a test costs only that test's result.

import { fork } from "node:child_process";
import { hash } from "node:crypto";
import { fileURLToPath } from "node:url";

import { SCHEMA_VERSION } from "./results.js";

// Every map is loaded as if it were served from this URL plus its file name.
// Expected and actual sources are both resolved against the map's URL, so
// consumers that return absolute URLs and consumers that return sources as
// written are compared on equal terms.
const MAP_BASE_URL = "https://test.invalid/dir/";

// Bounds the size of the results file.
const MAX_DETAIL_LENGTH = 300;

const CHILD = fileURLToPath(new URL("./child.js", import.meta.url));
const TEST_TIMEOUT_MS = 10_000;
// A consumer that has cost this many children is not given another one.
const MAX_CASUALTIES = 5;

function mapUrlFor(testFile) {
  return MAP_BASE_URL + testFile.path.split("/").pop();
}

function resolveSource(ref, mapUrl) {
  if (ref === null || ref === undefined) return null;
  try {
    return new URL(ref, mapUrl).href;
  } catch {
    return ref;
  }
}

export const message = e => (e instanceof Error ? e.message : String(e));

function normalizePosition(position, mapUrl) {
  return {
    source: resolveSource(position?.source ?? null, mapUrl),
    line: position?.line ?? null,
    column: position?.column ?? null,
    name: position?.name ?? null,
  };
}

function expectedPosition(action, mapUrl) {
  return {
    source: resolveSource(action.originalSource, mapUrl),
    line: action.originalLine,
    column: action.originalColumn,
    name: action.mappedName,
  };
}

// Sources under the synthetic map directory are shown relative to it, to keep
// details short.
const display = (field, value) =>
  field === "source" && typeof value === "string" && value.startsWith(MAP_BASE_URL)
    ? JSON.stringify("<map dir>/" + value.slice(MAP_BASE_URL.length))
    : JSON.stringify(value);

// Describes the fields in which two positions differ, or returns null if they
// are the same.
function describeMismatch(expected, actual) {
  const differences = ["source", "line", "column", "name"]
    .filter(field => expected[field] !== actual[field])
    .map(
      field =>
        `${field}: expected ${display(field, expected[field])}, got ${display(field, actual[field])}`
    );
  return differences.length === 0 ? null : differences.join("; ");
}

// Throws only for a problem that is not the consumer's doing; the caller
// reports that as an "error" outcome.
export async function runTest(adapter, test) {
  const actions = test.testActions ?? [];
  if (
    !adapter.ignoreList &&
    actions.some(action => action.actionType === "checkIgnoreList")
  ) {
    return { outcome: "unsupported", detail: "no ignore-list API" };
  }

  const handles = [];
  const load = async testFile => {
    const mapUrl = mapUrlFor(testFile);
    const handle = await adapter.load(testFile.content, mapUrl);
    handles.push(handle);
    return { handle, mapUrl };
  };

  try {
    let main;
    try {
      main = await load(test.sourceMapFile);
    } catch (e) {
      return test.sourceMapIsValid
        ? { outcome: "fail", detail: `rejected valid map: ${message(e)}` }
        : { outcome: "pass" };
    }
    if (!test.sourceMapIsValid) {
      return { outcome: "lenient" };
    }

    for (const [index, action] of actions.entries()) {
      const failure = await runAction(adapter, main, action, load);
      if (failure) {
        const where =
          action.actionType === "checkIgnoreList"
            ? action.actionType
            : `${action.actionType} ${action.generatedLine}:${action.generatedColumn}`;
        return { outcome: "fail", detail: `action ${index} (${where}): ${failure}` };
      }
    }
    return { outcome: "pass" };
  } finally {
    for (const handle of handles) adapter.dispose?.(handle);
  }
}

// Returns a description of the mismatch, or null if the action's expectation
// is met.
async function runAction(adapter, main, action, load) {
  switch (action.actionType) {
    case "checkMapping":
    case "checkMappingTransitive": {
      let { handle, mapUrl } = main;
      let position = normalizePosition(
        await adapter.originalPositionFor(handle, action.generatedLine, action.generatedColumn),
        mapUrl
      );
      for (const intermediate of action.intermediateMaps ?? []) {
        if (position.source === null) break;
        try {
          ({ handle, mapUrl } = await load(intermediate));
        } catch (e) {
          return `rejected intermediate map: ${message(e)}`;
        }
        position = normalizePosition(
          await adapter.originalPositionFor(handle, position.line, position.column),
          mapUrl
        );
      }
      return describeMismatch(expectedPosition(action, mapUrl), position);
    }
    case "checkIgnoreList": {
      const ignored = new Set(
        adapter.ignoreList(main.handle).map(source => resolveSource(source, main.mapUrl))
      );
      const missing = action.present.filter(
        source => !ignored.has(resolveSource(source, main.mapUrl))
      );
      return missing.length === 0
        ? null
        : `not in the ignore list: ${missing.join(", ")}`;
    }
    default:
      throw new Error(`unknown action type ${action.actionType}`);
  }
}

const hashOf = test => hash("sha256", JSON.stringify(test));

const startChild = name =>
  fork(CHILD, [name], { stdio: ["ignore", "ignore", "inherit", "ipc"] })
    // A failed send is followed by the exit that explains it.
    .on("error", () => {});

// Has the child run one test. Resolves to the result and whether the child
// survived; a child that dies or takes too long has failed the test.
function runInChild(child, test) {
  return new Promise(resolve => {
    const finish = (result, alive) => {
      clearTimeout(timer);
      child.off("message", onMessage);
      child.off("exit", onExit);
      resolve({ result, alive });
    };
    const onMessage = result => finish(result, true);
    const onExit = (code, signal) =>
      finish({ outcome: "fail", detail: `crashed (${signal ?? `exit code ${code}`})` }, false);
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish(
        { outcome: "fail", detail: `timed out after ${TEST_TIMEOUT_MS / 1000} s` },
        false
      );
    }, TEST_TIMEOUT_MS);
    child.on("message", onMessage);
    child.on("exit", onExit);
    child.send(test);
  });
}

export async function runSuites(adapters, suites) {
  const results = {
    schemaVersion: SCHEMA_VERSION,
    consumers: adapters.map(({ name, version }) => ({ name, version })),
    suites: suites.map(suite => ({
      kind: suite.kind,
      name: suite.name,
      tests: suite.tests.map(test => ({ name: test.name, hash: hashOf(test), results: {} })),
    })),
  };
  // Each test, with the place its results go.
  const slots = suites.flatMap((suite, suiteIndex) =>
    suite.tests.map((test, testIndex) => ({
      test,
      cells: results.suites[suiteIndex].tests[testIndex].results,
    }))
  );

  for (const { name } of adapters) {
    let child = null;
    let casualties = 0;
    for (const { test, cells } of slots) {
      let result;
      if (casualties === MAX_CASUALTIES) {
        result = {
          outcome: "error",
          detail: `not run: the consumer crashed or timed out ${MAX_CASUALTIES} times`,
        };
      } else {
        child ??= startChild(name);
        let alive;
        ({ result, alive } = await runInChild(child, test));
        if (!alive) {
          child = null;
          casualties++;
        }
      }
      if (result.detail !== undefined) {
        result.detail = result.detail.slice(0, MAX_DETAIL_LENGTH);
      }
      cells[name] = result;
    }
    child?.kill();
  }
  return results;
}
