# Consumer matrix

This directory runs the tests in this repository against a few real source map
consumers and reports how each one responds. It exists to help review changes
to the tests: when a pull request adds or changes a test, the reviewer can see
whether real implementations agree with it. Only the interpreting suites are
run; the decoding suites are not covered yet.

It is informational. A consumer failing a test never fails CI, and the
workflow must not be made a required check. Nothing in this directory is part
of the published `@tc39/source-map-tests` package.

## What a reviewer sees

The [Consumer matrix workflow](../.github/workflows/consumer-matrix.yml) runs
on every pull request. Its job summary shows:

- the tests that the pull request added or modified, and any test whose result
  changed, with the result for each consumer;
- the full test × consumer matrix, collapsed, with the reason for each
  failure.

"Changed" is relative to a baseline: the same run on the commit the pull
request is being merged into, using that commit's adapters and consumer
versions. If that commit has no matrix, or its run fails, the summary shows
the full matrix and says that no baseline was available.

A result counts as changed when its outcome changes. A test that fails before
and after, but for a different reason, is not listed.

## Outcomes

Each test has one outcome per consumer:

| | Outcome | Meaning |
|---|---|---|
| ✅ | `pass` | A valid map loaded and every action matched, or an invalid map was rejected |
| ❌ | `fail` | A valid map was rejected, an action gave the wrong answer, or the consumer crashed or hung |
| 🔵 | `lenient` | An invalid map was accepted |
| ⬜ | `unsupported` | The adapter has no API for something the test needs |
| 💥 | `error` | The adapter or the harness threw; the matrix itself may be broken |

`lenient` is separate from `fail` because the specification makes most errors
optional: a consumer that accepts an invalid map is permissive, not wrong.

`unsupported` is only for a missing API. A consumer that does not implement a
feature, such as a proposal, simply shows `fail` on its tests.

## Running it locally

Use the Node version in [`.node-version`](.node-version). The `node` column
tests the Node that runs the matrix, so another version can give other results
than CI does.

From the repository root:

```sh
node scripts/build-npm-package.js
npm ci --prefix consumers
node consumers/run.js --package npm-package --out /tmp/head.json
node consumers/render.js --head /tmp/head.json > /tmp/summary.md
```

`run.js` prints the outcome counts per consumer and writes the results as
JSON. `render.js` turns results into markdown. Without `--base` it has nothing
to compare with, so the summary shows the full matrix.

### Comparing with a baseline

To see what a reviewer will see, run the matrix on the commit that the change
will be merged into as well, and give both results to `render.js`. A second
working tree keeps the two apart, since each run uses its own adapters and
consumer versions:

```sh
git worktree add /tmp/base origin/main
cd /tmp/base
node scripts/build-npm-package.js
npm ci --prefix consumers
node consumers/run.js --package npm-package --out /tmp/base.json
cd -
node consumers/render.js --head /tmp/head.json --base /tmp/base.json > /tmp/summary.md
git worktree remove --force /tmp/base
```

If the baseline's `.node-version` differs, switch to that version for its run,
as CI does.

### Using the results from CI

Each run of the workflow uploads its `head.json`, and its `base.json` when
there was a baseline, as an artifact named `consumer-matrix`, kept for seven
days. To render them again without running anything:

```sh
gh run download <run id> --name consumer-matrix --dir /tmp/ci
node consumers/render.js --head /tmp/ci/head.json --base /tmp/ci/base.json
```

## Adding a consumer

A JavaScript consumer needs an adapter in `adapters/`. The steps are:

1. Add the consumer's package to `package.json` with an exact version, and
   run `npm install` so that `package-lock.json` is updated. Dependabot
   already watches this directory, so it needs no configuration.
2. Write the adapter, `adapters/<name>.js`, as described below.
3. Add the adapter to the list in `adapters/index.js`. The order of that list
   is the order of the columns.
4. [Run the matrix locally](#running-it-locally) and read the new column.
   Look into every `error`, which means the adapter or the harness threw, and
   every `fail` on a test that the other consumers pass: either may be a
   mistake in the adapter and not the consumer's behavior.
5. Add a row to the table under [Consumers](#consumers), and explain under
   [Known results](#known-results) any result that reflects how the consumer
   works.

The adapter exports:

```js
export default {
  name: "my-consumer", // the column name
  version: "1.2.3",

  // Throw (or reject) if the consumer rejects the map. Decode the mappings
  // fully before returning, so that invalid mappings are reported here.
  load(mapText, mapUrl) {},

  // Lines and columns are 0-based, in and out. For an unmapped position,
  // return null, or leave the fields null or unset. Return sources as the
  // consumer gives them; the harness resolves them. May return a promise.
  originalPositionFor(handle, line, column) {
    return { source, line, column, name };
  },

  // Optional: the sources in the ignore list. Leave it out if the consumer
  // has no ignore-list API.
  ignoreList(handle) {},

  // Optional: release the handle.
  dispose(handle) {},
};
```

An adapter only translates the consumer's API. What a test means, and whether
it passed, is decided in `lib/harness.js`, so that every consumer is judged
the same way.

A consumer with no API for looking a position up can still have a column, if
some other way can be found to ask it the same question.
[`adapters/rollup.js`](adapters/rollup.js) is an example.

## How a test is run

Each consumer runs in its own child process, which is sent the tests one at a
time. For each test, the harness:

1. Loads the test's map through the adapter. If the consumer rejects the map,
   the test is a `pass` for an invalid map and a `fail` for a valid one. If
   the consumer accepts an invalid map, the test is `lenient`.
2. Performs the test's actions in order and compares each answer with the
   expected one. The first mismatch makes the test a `fail`.

An exception anywhere else, such as in a lookup or in the harness's own code,
makes the test an `error`.

If the child process exits, or spends more than 10 seconds on a test, that
test is a `fail` for that consumer, with what happened as its detail. A new
child process carries on from the next test, so the other results are not
lost. A consumer that does this five times is not started again, and its
remaining tests are `error`.

`run.js` exits with a nonzero status only when it cannot produce the results
at all. No outcome, `error` included, changes its exit status.

## Consumers

| Column | Consumer | Version comes from |
|---|---|---|
| `source-map` | [Mozilla's `source-map`](https://github.com/mozilla/source-map) | `package.json` |
| `trace-mapping` | [`@jridgewell/trace-mapping`](https://github.com/jridgewell/sourcemaps/tree/main/packages/trace-mapping) | `package.json` |
| `node` | Node's built-in [`SourceMap`](https://nodejs.org/api/module.html#class-modulesourcemap) | `.node-version` |
| `chrome-devtools` | The [`SourceMap`](https://github.com/ChromeDevTools/devtools-frontend/blob/main/front_end/core/sdk/SourceMap.ts) class of Chrome DevTools | `package.json` |
| `rollup` | [Rollup](https://rollupjs.org/), as it combines the maps of a module | `package.json` |

Versions are pinned exactly. Dependabot proposes updates to the npm packages,
and each update's pull request shows which results the new version changes.
The Node version in `.node-version` is updated by hand.

There is no separate column for Babel, because Babel has no source map
consumer of its own: it reads source maps with `@jridgewell/trace-mapping`.
This was checked in the published Babel 8.1.5 packages in December 2026:

- `@babel/generator` loads the input source map with `new TraceMap(map)` and
  looks positions up with `originalPositionFor`;
- `@babel/cli` uses `AnyMap` when it combines the maps of several files;
- `@babel/core` only extracts and parses the map (with `convert-source-map`)
  and passes it to the generator.

The `trace-mapping` column is therefore the closest thing to a Babel column,
but it is not the same thing. The adapter loads maps with `AnyMap` and a map
URL, where Babel's generator uses `TraceMap` without one, and Babel may
depend on a different version than the one pinned here. If a later Babel
reads source maps some other way, the column says nothing about it.

The `chrome-devtools` column tests the class that DevTools reads source maps
with, taken from the
[`chrome-devtools-frontend`](https://www.npmjs.com/package/chrome-devtools-frontend)
package. The last component of that package's version is the Chromium commit
position of its sources. It does not test a browser: how DevTools finds and
fetches a map is not covered.

The package holds the TypeScript sources of DevTools, which Node cannot load
as they are. The adapter bundles the class and what it imports with esbuild
when it is first used, and replaces two modules that the DevTools build
generates, and the package therefore lacks, with stubs;
[`adapters/chrome-devtools.js`](adapters/chrome-devtools.js) describes how.
`esbuild` is in `package.json` for this only. It is not a column.

Rollup is a bundler, not a library for reading source maps, and it has no
API for looking a position up. What it does have is its own code for tracing a
position through the map that a plugin attaches to a module, which it uses to
combine that map with the maps of later transforms. The `rollup` column tests
that code. For each lookup, the adapter runs a build of one placeholder
module and reads the answer from `this.getCombinedSourcemap()`;
[`adapters/rollup.js`](adapters/rollup.js) describes how.

The column therefore says how Rollup reads a map it is given. It says nothing
about the maps Rollup writes for a bundle, where only some positions of each
module are traced. Rollup decodes mappings with a bundled copy of
`@jridgewell/sourcemap-codec`; tracing, index maps, and the resolution of
sources are its own.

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
- **`node` is `unsupported` on `ignoreListValid1`.** `SourceMap` has no API for
  the ignore list, and this is the one test that inspects it. The other
  ignore-list tests are invalid maps, which only need to be loaded.
- **`source-map` fails `ignoreListValid1`.** The library reads only the older
  `x_google_ignoreList` field, not `ignoreList`.
- **`source-map`, `trace-mapping`, and `chrome-devtools` fail
  `sourcesNullSourcesContentNonNull`.** For a `null` entry in `sources`, the
  test expects a lookup to report no source. `source-map` and
  `chrome-devtools` report a source named `null` and `trace-mapping` reports
  an empty one, each resolved against the map's URL. The adapters pass these
  through unchanged.
- **`chrome-devtools` is the only consumer to reject
  `invalidMappingSegmentWithZeroFields` and `ignoreListWrongType3`,** and the
  only one to accept `indexMapMissingMap`.
- **`rollup` is `unsupported` on `ignoreListValid1`.** Rollup does not read
  the ignore list of a map it is given. It only writes one, from its
  `sourcemapIgnoreList` option.
- **`rollup` fails `sourcesNullSourcesContentNonNull`.** Rollup treats a
  mapping to a `null` entry in `sources` as unmapped, so it reports no line or
  column either, where the test expects them.
- **`rollup` accepts most invalid maps.** It does not validate the maps it is
  given. Where it does reject one, that is usually a `TypeError` from using a
  field of the wrong type, not a deliberate check.
- **Every consumer but `chrome-devtools` fails four of the `range-mappings`
  tests** (`rangeMappingsVLQContinuationBit`, `rangeMappingsSimple`,
  `rangeMappingsMultipleMappings`, `rangeMappingsNewline`). DevTools
  implements the proposal; the others do not yet. For them, the other valid
  tests in that suite pass because their expectations happen to hold without
  range mappings.

## Results format

`run.js` writes one JSON file, and `lib/render.js` reads nothing else:

```json
{
  "schemaVersion": 1,
  "consumers": [{ "name": "source-map", "version": "0.8.0" }],
  "suites": [
    {
      "kind": "interpreting",
      "name": "source-map-spec",
      "tests": [
        {
          "name": "basicMapping",
          "hash": "<SHA-256 of the test's entry in the built package>",
          "results": {
            "source-map": { "outcome": "pass" },
            "node": { "outcome": "fail", "detail": "<why>" }
          }
        }
      ]
    }
  ]
}
```

The `hash` is how a modified test is detected. A consumer written in another
language could take part by producing its column of this file, though nothing
merges such a file in yet.
