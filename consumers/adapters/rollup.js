// Adapter for Rollup.
//
// Rollup has no API for looking a position up in a source map. It reads the
// maps that plugins attach to modules and combines them with the maps of later
// transforms. The adapter asks its questions through that: each lookup is a
// build of one module, in which
//
//   1. a `load` hook attaches the test's map to the module;
//   2. a `transform` hook adds a map with a single mapping, from the start of
//      the module to the position being looked up;
//   3. a later `transform` hook asks for the combined map, in which the start
//      of the module now maps to wherever Rollup traced that position.
//
// The module's code is a placeholder. Rollup does not compare it with the map.

import { rollup } from "rollup";
import pkg from "rollup/package.json" with { type: "json" };

const BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

// Decodes the fields of one segment. The combined map of a probe holds at
// most one, so this reads Rollup's answer; it is never applied to a test's map.
function decodeSegment(segment) {
  const fields = [];
  let value = 0;
  let scale = 1;
  for (const char of segment) {
    const digit = BASE64.indexOf(char);
    value += (digit & 31) * scale;
    if (digit & 32) {
      scale *= 32;
    } else {
      fields.push(value % 2 === 1 ? -(value - 1) / 2 : value / 2);
      value = 0;
      scale = 1;
    }
  }
  return fields;
}

// Returns Rollup's combined map for a module that was loaded with `mapText`
// and then transformed with a map from 0:0 to `line`:`column`.
async function probe({ id, mapText }, line, column) {
  let combined;
  const bundle = await rollup({
    input: id,
    logLevel: "silent",
    plugins: [
      {
        name: "attach-map",
        resolveId: source => (source === id ? id : null),
        load: source => (source === id ? { code: "export default 0;", map: mapText } : null),
      },
      {
        name: "point-at-position",
        transform: code => ({
          code,
          map: { version: 3, sources: [id], names: [], mappings: [[[0, 0, line, column]]] },
        }),
      },
      {
        name: "read-combined-map",
        transform() {
          combined = this.getCombinedSourcemap();
          return null;
        },
      },
    ],
  });
  await bundle.close();
  return combined;
}

export default {
  name: "rollup",
  version: pkg.version,

  async load(mapText, mapUrl) {
    // Rollup resolves sources as paths against the module's directory, so the
    // module is given the path of the map's URL.
    const handle = { id: new URL(mapUrl).pathname, mapText, mapUrl };
    // Rollup reads the map when it combines it; do that once, so that a map it
    // cannot read is reported here.
    await probe(handle, 0, 0);
    return handle;
  },

  async originalPositionFor(handle, line, column) {
    const map = await probe(handle, line, column);
    const segment = decodeSegment(map.mappings.split(/[;,]/)[0]);
    if (segment.length < 4) {
      return { source: null, line: null, column: null, name: null };
    }
    return {
      // A path in the module's directory goes back into the map URL's space;
      // a source that is a URL is left as it is.
      source: new URL(map.sources[segment[1]], handle.mapUrl).href,
      line: segment[2],
      column: segment[3],
      name: segment.length === 5 ? map.names[segment[4]] : null,
    };
  },

  // No `ignoreList`: Rollup does not read the ignore list of a map it is given.
};
