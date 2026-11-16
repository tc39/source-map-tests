# Consumer matrix

This directory runs the tests in this repository against a few real source map
consumers and reports how each one responds. It exists to help review changes
to the tests: when a pull request adds or changes a test, the reviewer can see
whether real implementations agree with it.

It is informational. A consumer failing a test never fails CI, and the
workflow must not be made a required check. Nothing in this directory is part
of the published `@tc39/source-map-tests` package.

## What a reviewer sees

The [Consumer matrix workflow](../.github/workflows/consumer-matrix.yml) runs
on every pull request. Its job summary shows:

- the tests that the pull request added or modified, and any test whose result
  changed, with the result for each consumer;
- the full test × consumer matrix, collapsed.

"Changed" is relative to a baseline: the same run on the commit the pull
request is being merged into, using that commit's adapters and consumer
versions. If that commit has no matrix, or its run fails, the summary shows
the full matrix and says that no baseline was available.

## Outcomes

Each test has one outcome per consumer:

| | Outcome | Meaning |
|---|---|---|
| ✅ | `pass` | A valid map loaded and every action matched, or an invalid map was rejected |
| ❌ | `fail` | A valid map was rejected, or an action gave the wrong answer |
| 🔵 | `lenient` | An invalid map was accepted |
| ⬜ | `unsupported` | The adapter has no API for something the test needs |
| 💥 | `error` | The adapter or the harness threw; the matrix itself may be broken |

`lenient` is separate from `fail` because the specification makes most errors
optional: a consumer that accepts an invalid map is permissive, not wrong.

`unsupported` is only for a missing API. A consumer that does not implement a
feature, such as a proposal, simply shows `fail` on its tests.

## Consumers

| Column | Consumer | Version comes from |
|---|---|---|
| `source-map` | [Mozilla's `source-map`](https://github.com/mozilla/source-map) | `package.json` |
| `trace-mapping` | [`@jridgewell/trace-mapping`](https://github.com/jridgewell/sourcemaps/tree/main/packages/trace-mapping) | `package.json` |
| `node` | Node's built-in [`SourceMap`](https://nodejs.org/api/module.html#class-modulesourcemap) | `.node-version` |

Versions are pinned exactly. Dependabot proposes updates to the npm packages,
and each update's pull request shows which results the new version changes.
The Node version in `.node-version` is updated by hand.

Only the interpreting suites are run. The decoding suites are not covered yet.

## Running it locally

From the repository root:

```sh
node scripts/build-npm-package.js
cd consumers
npm ci
npm test
node run.js --package ../npm-package --out /tmp/head.json
node render.js --head /tmp/head.json --summary-out /tmp/summary.md
```

`run.js` prints the outcome counts per consumer and writes the results as
JSON. `render.js` turns results into markdown; give it `--base` with a second
results file to see only what differs.

`npm test` runs the harness's self-test, which uses a fake consumer, and smoke
tests of the real adapters.

## How sources are compared

Tests name original sources as written in the map, for example
`basic-mapping-original.js` or `theroot/basic-mapping-original.js`. Consumers
differ in what they return: some resolve sources to absolute URLs, some return
them as written.

The harness loads every map as if it were served from
`https://test.invalid/dir/<map file name>`, resolves both the expected source
and the consumer's answer against that URL, and compares the results. A
consumer is therefore not penalized for the form of its answer, but one that
ignores `sourceRoot`, say, still fails.

The test format does not say that expected sources are relative to the map's
URL. That is this harness's reading of it.

## Known results

Some results are worth explaining, because they reflect how a consumer works
and not a problem with a test:

- **`node` fails `sourceRootResolution`.** The `SourceMap` class takes no map
  URL and does not apply `sourceRoot`. Node's own runner for these tests skips
  the test for that reason. Node does apply `sourceRoot` when it loads a map
  for a module itself, but the adapter uses the public class directly.
- **`node` is `unsupported` on ignore-list tests.** `SourceMap` has no API for
  the ignore list.
- **`source-map` fails `ignoreListValid1`.** The library reads only the older
  `x_google_ignoreList` field, not `ignoreList`.
- **`source-map` and `trace-mapping` fail `sourcesNullSourcesContentNonNull`.**
  For a `null` entry in `sources`, the test expects a lookup to report no
  source. `source-map` reports a source named `null` and `trace-mapping`
  reports an empty one, each resolved against the map's URL. The adapters pass
  these through unchanged.
- **Every consumer fails the valid `range-mappings` tests.** None of them
  implements the proposal yet.

## Adding a consumer

A JavaScript consumer needs an adapter in `adapters/`, exporting:

```js
export default {
  name: "my-consumer", // the column name
  version: "1.2.3",
  supports: { ignoreList: true },

  // Throw (or reject) if the consumer rejects the map. Decode the mappings
  // fully before returning, so that invalid mappings are reported here.
  load(mapText, mapUrl) {},

  // Lines and columns are 0-based, in and out. For an unmapped position,
  // return null for all four fields.
  originalPositionFor(handle, line, column) {
    return { source, line, column, name };
  },

  // The sources in the ignore list. Only called if supports.ignoreList.
  ignoreList(handle) {},

  // Optional: release the handle.
  dispose(handle) {},
};
```

An adapter only translates the consumer's API. What a test means, and whether
it passed, is decided in `lib/harness.js`, so that every consumer is judged
the same way. Add the adapter to `adapters/index.js`, its package to
`package.json` with an exact version, and a few smoke tests to
`test/adapters.test.js`.

A consumer in another language can take part by producing the same results
JSON that `run.js` writes; `lib/render.js` reads nothing else.
