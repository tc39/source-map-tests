// Runs interpreting tests through consumer adapters and decides the outcome of
// each test. All test semantics live here; adapters only translate a
// consumer's API (see ../README.md).

import { createHash } from "node:crypto";

// Every map is loaded as if it were served from this URL plus its file name.
// Expected and actual sources are both resolved against the map's URL, so
// consumers that return absolute URLs and consumers that return sources as
// written are compared on equal terms.
export const MAP_BASE_URL = "https://test.invalid/dir/";

const MAX_DETAIL_LENGTH = 300;

export function mapUrlFor(testFile) {
  return MAP_BASE_URL + testFile.path.split("/").pop();
}

export function resolveSource(ref, mapUrl) {
  if (ref === null || ref === undefined) return null;
  try {
    return new URL(ref, mapUrl).href;
  } catch {
    return ref;
  }
}

const message = e => (e instanceof Error ? e.message : String(e));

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

export async function runTest(adapter, test) {
  const actions = test.testActions ?? [];
  if (
    !adapter.supports.ignoreList &&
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
      return { outcome: "lenient", detail: "accepted invalid map" };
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
  } catch (e) {
    return { outcome: "error", detail: message(e) };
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
        adapter.originalPositionFor(handle, action.generatedLine, action.generatedColumn),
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
          adapter.originalPositionFor(handle, position.line, position.column),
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

const hashOf = test => createHash("sha256").update(JSON.stringify(test)).digest("hex");

export async function runSuites(adapters, suites) {
  const results = {
    schemaVersion: 1,
    consumers: adapters.map(({ name, version }) => ({ name, version })),
    suites: suites.map(suite => ({
      kind: suite.kind,
      name: suite.name,
      tests: suite.tests.map(test => ({ name: test.name, hash: hashOf(test), results: {} })),
    })),
  };

  for (const adapter of adapters) {
    for (const [suiteIndex, suite] of suites.entries()) {
      for (const [testIndex, test] of suite.tests.entries()) {
        let result;
        try {
          result = await runTest(adapter, test);
        } catch (e) {
          result = { outcome: "error", detail: message(e) };
        }
        if (result.detail !== undefined) {
          result.detail = result.detail.slice(0, MAX_DETAIL_LENGTH);
        }
        results.suites[suiteIndex].tests[testIndex].results[adapter.name] = result;
      }
    }
  }
  return results;
}
